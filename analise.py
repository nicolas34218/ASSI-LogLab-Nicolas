"""Lê os logs do LogLab (JSON Lines, .gz ou não) e gera o dados.js do dashboard.

Autor: Nicolas Pereira Dias (Matrícula: 20231035000360)
Uso:   python analise.py [arquivo_de_log] [-o dados.js]
"""
import argparse
import gzip
import json
import statistics
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

PASTA = Path(__file__).parent
PADRAO = PASTA / "ecommerce_ds_f15037cc1cd0.jsonl.gz"

# duração 0 por definição
SEM_LATENCIA = {"checkout_received", "checkout_started"}

# Limiares de detecção (por minuto)
FATOR_LATENCIA = 3   # p95 do minuto acima de 3x o p95 típico do serviço
MIN_ATAQUE = 10      # eventos de ataque no minuto
TOLERANCIA = 1       # minutos "normais" tolerados dentro de um mesmo incidente

FALHAS_CHECKOUT = ("checkout_payment_failed", "checkout_rejected")


def percentil(hist, p):
    """Percentil nearest-rank a partir de um histograma {valor: contagem}."""
    total = sum(hist.values())
    if not total:
        return None
    alvo, soma = max(1, -(-total * p // 100)), 0
    for valor in sorted(hist):
        soma += hist[valor]
        if soma >= alvo:
            return valor


def somar(hists):
    total = Counter()
    for h in hists:
        total.update(h)
    return total


def abrir(caminho):
    opener = gzip.open if str(caminho).endswith(".gz") else open
    return opener(caminho, "rt", encoding="utf-8")


def minuto_de(ts, cache={}):
    """'2026-12-07T00:01:...' -> minutos desde a época."""
    chave = ts[:16]
    m = cache.get(chave)
    if m is None:
        d = datetime.fromisoformat(chave).replace(tzinfo=timezone.utc)
        m = cache[chave] = int(d.timestamp()) // 60
    return m


def iso(minuto):
    return datetime.fromtimestamp(minuto * 60, timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def ler(caminho):
    d = {
        "total": 0, "invalidas": 0, "primeiro": None, "ultimo": None, "dataset": set(),
        "minuto": defaultdict(Counter),          # minuto -> contadores
        # (minuto, serviço) -> histograma
        "lat": defaultdict(Counter),
        "servico_status": Counter(),             # (serviço, status)
        "servico_evento": Counter(),             # (serviço, evento, status, level)
        "pedidos": {},                           # order_id -> (valor, minuto)
        "compras_repetidas": 0,
        "traces": {},                            # trace_id -> etapas do checkout
        "ips": {},                               # IPs com ataque
        "auth_ip": defaultdict(Counter),         # ip -> eventos em /auth/login
        # "MÉTODO rota" -> total, 4xx, 5xx
        "rotas": defaultdict(Counter),
        # (minuto, host, rota) -> histograma
        "pay": defaultdict(Counter),
    }
    with abrir(caminho) as f:
        for linha in f:
            try:
                r = json.loads(linha)
                ts, servico, evento, status = r["timestamp"], r["service"], r["event"], r["status"]
                m = minuto_de(ts)
            except (ValueError, KeyError):
                d["invalidas"] += 1
                continue
            d["total"] += 1
            d["dataset"].add(r.get("dataset_id", ""))
            # os timestamps têm número variável de casas decimais: compare como data
            chave = (ts[:19], float("0" + ts[19:-1]))
            if d["primeiro"] is None or chave < d["primeiro"][0]:
                d["primeiro"] = (chave, ts)
            if d["ultimo"] is None or chave > d["ultimo"][0]:
                d["ultimo"] = (chave, ts)

            c = d["minuto"][m]
            c["n"] += 1
            c["s:" + servico] += 1
            if status >= 500:
                c["e5"] += 1
                c["e5:" + servico] += 1
            elif status >= 400:
                c["e4"] += 1
                c["e4:" + servico] += 1
            c["ev:" + evento] += 1
            d["servico_status"][servico, status] += 1
            d["servico_evento"][servico, evento, status, r["level"]] += 1

            dur = r.get("duration_ms")
            if dur is not None and evento not in SEM_LATENCIA:
                d["lat"][m, servico][dur] += 1
                if servico == "payment-gateway":
                    d["pay"][m, r["host"], r["route"]][dur] += 1

            ip, rota = r["client_ip"], r["route"]
            rt = d["rotas"][r["method"] + " " + rota]
            rt["n"] += 1
            if status >= 400:
                rt["e5" if status >= 500 else "e4"] += 1
            if rota == "/auth/login":
                d["auth_ip"][ip][evento] += 1
            if servico == "waf-edge":
                c["waf_web" if evento == "request_blocked" else "waf_auth"] += 1
                a = d["ips"].get(ip)
                if a is None:
                    a = d["ips"][ip] = {"eventos": Counter(), "rotas": Counter(), "agentes": Counter(),
                                        "paises": Counter(), "de": m, "ate": m}
                a["eventos"][evento] += 1
                a["rotas"][r["method"] + " " + rota] += 1
                a["agentes"][r["user_agent"]] += 1
                a["paises"][r["country"]] += 1
                a["de"], a["ate"] = min(a["de"], m), max(a["ate"], m)

            oid = r.get("order_id")
            if oid:
                d["traces"].setdefault(r["trace_id"], []).append(
                    (ts, servico, evento, status, dur, r["span_id"], r.get("parent_span_id"), oid, r["host"], rota))
                if evento == "purchase_completed":
                    if oid in d["pedidos"]:
                        d["compras_repetidas"] += 1
                    else:
                        d["pedidos"][oid] = (r["order_value"], m)
    if not d["total"]:
        raise SystemExit(f"Nenhum evento válido em {caminho}")
    return d


def janelas(minutos):
    """Agrupa minutos sinalizados em intervalos [início, fim]."""
    out = []
    for m in sorted(minutos):
        if out and m - out[-1][1] <= TOLERANCIA + 1:
            out[-1][1] = m
        else:
            out.append([m, m])
    return out


def detectar(d):
    minutos = sorted(d["minuto"])
    p95 = {}
    for chave, h in d["lat"].items():
        p95[chave] = percentil(h, 95)
    base = {}
    for s in {s for _, s in d["lat"]}:
        base[s] = statistics.median(v for (_, sv), v in p95.items() if sv == s)

    def lentos(servico):
        return {m for m in minutos
                if (m, servico) in p95 and p95[m, servico] > FATOR_LATENCIA * base[servico]
                and sum(d["lat"][m, servico].values()) >= 5}

    sinais = {
        "pagamento": lentos("payment-gateway"),
        "catalogo": lentos("catalog-api"),
        "forca_bruta": {m for m in minutos if d["minuto"][m]["waf_auth"] >= MIN_ATAQUE},
        "ataque_web": {m for m in minutos if d["minuto"][m]["waf_web"] >= MIN_ATAQUE},
    }
    # qualquer outro serviço que degrade também é reportado
    for s in base:
        if s not in ("payment-gateway", "catalog-api", "checkout-service", "waf-edge") and lentos(s):
            sinais["lat:" + s] = lentos(s)
    return sinais, p95, base


def montar_incidentes(d, sinais, base):
    incidentes = []
    for tipo, minutos in sinais.items():
        for ini, fim in janelas(minutos):
            faixa = [m for m in range(ini, fim + 1) if m in d["minuto"]]
            soma = somar(d["minuto"][m] for m in faixa)
            inc = {"tipo": tipo, "ini": ini,
                   "fim": fim + 1, "eventos": soma["n"]}

            def lat(servico):
                return percentil(somar(d["lat"].get((m, servico), {}) for m in faixa), 95)

            if tipo == "pagamento":
                inc["servicos"] = "payment-gateway, checkout-service"
                inc["p95"], inc["base"] = lat(
                    "payment-gateway"), base["payment-gateway"]
                inc["falhas"] = soma["ev:checkout_payment_failed"]
                inc["ev"] = (f"p95 do pagamento {inc['p95']} ms (típico {inc['base']:.0f} ms); "
                             f"{soma['ev:payment_gateway_timeout']} timeouts (504), "
                             f"{soma['ev:circuit_breaker_open']} circuit breaker (503), "
                             f"{inc['falhas']} checkouts perdidos (502)")
            elif tipo == "catalogo":
                inc["servicos"] = "catalog-api"
                inc["p95"], inc["base"] = lat(
                    "catalog-api"), base["catalog-api"]
                inc["ev"] = (f"p95 do catálogo {inc['p95']} ms (típico {inc['base']:.0f} ms); "
                             f"{soma['ev:database_connection_timeout']} database_connection_timeout (503)")
            elif tipo == "forca_bruta":
                inc["servicos"] = "waf-edge (/auth/login)"
                inc["ev"] = (f"{soma['waf_auth']} requisições maliciosas de login: respostas 401 e 429 "
                             f"(rate limit) no WAF")
            elif tipo == "ataque_web":
                inc["servicos"] = "waf-edge"
                inc["ev"] = f"{soma['waf_web']} requisições bloqueadas (403): SQL injection e path traversal"
            else:
                s = tipo[4:]
                inc["servicos"] = s
                inc["ev"] = f"p95 {lat(s)} ms (típico {base[s]:.0f} ms)"
            incidentes.append(inc)
    return sorted(incidentes, key=lambda i: (i["ini"], i["tipo"]))


def transacoes(d, minutos_pag):
    """Funil por trace_id, dentro e fora das janelas de pagamento, e um exemplo."""
    funil = {k: Counter() for k in ("normal", "degradado")}
    exemplo = None
    sem_estorno = 0
    for trace, etapas in d["traces"].items():
        etapas.sort(key=lambda e: e[0][:19])
        nomes = {e[2] for e in etapas}
        inicio = next((e for e in etapas if e[2] in (
            "checkout_received", "checkout_started")), None)
        if inicio is None:
            continue
        lado = "degradado" if minuto_de(inicio[0]) in minutos_pag else "normal"
        f = funil[lado]
        f["iniciados"] += 1
        for nome in ("stock_reserved", "insufficient_stock", "payment_authorized", "purchase_completed",
                     "payment_gateway_timeout", "circuit_breaker_open", "checkout_payment_failed",
                     "checkout_rejected", "stock_released"):
            if nome in nomes:
                f[nome] += 1
        if "checkout_payment_failed" in nomes:
            if "stock_released" not in nomes:
                sem_estorno += 1
            if lado == "degradado" and "payment_gateway_timeout" in nomes and (
                    exemplo is None or etapas[0][0] < exemplo[1][0][0]):
                exemplo = (trace, etapas)
    if exemplo:
        exemplo = {"trace_id": exemplo[0], "pedido": exemplo[1][0][7], "etapas": [
            {"ts": e[0], "servico": e[1], "evento": e[2], "status": e[3], "ms": e[4],
             "span": e[5], "pai": e[6] or "", "host": e[8], "rota": e[9]} for e in exemplo[1]]}
    return {"funil": funil, "exemplo": exemplo, "falhas_sem_estorno": sem_estorno}


def resumir(d, arquivo):
    sinais, p95, base = detectar(d)
    incidentes = montar_incidentes(d, sinais, base)
    afetados = {}
    for tipo, servico in (("pagamento", "payment-gateway"), ("pagamento", "checkout-service"),
                          ("catalogo", "catalog-api")):
        afetados[servico] = {m for i in incidentes if i["tipo"]
                             == tipo for m in range(i["ini"], i["fim"])}

    servicos = sorted({s for s, _ in d["servico_status"]})
    status = sorted({st for _, st in d["servico_status"]})
    latencia = []
    for s in servicos:
        chaves = [k for k in d["lat"] if k[1] == s]
        if not chaves:
            continue
        ruins = afetados.get(s, set())
        linha = {"servico": s}
        for nome, filtro in (("geral", lambda m: True), ("normal", lambda m: m not in ruins),
                             ("incidente", lambda m: m in ruins)):
            h = somar(d["lat"][k] for k in chaves if filtro(k[0]))
            linha[nome] = [percentil(h, p)
                           for p in (50, 95, 99)] if h else None
        latencia.append(linha)

    # pagamento por instância e rota durante a degradação (há um culpado?)
    ruins = afetados["payment-gateway"]
    cortes = {}
    for nome, idx in (("host", 1), ("rota", 2)):
        linhas = []
        for valor in sorted({k[idx] for k in d["pay"]}):
            dentro = somar(h for k, h in d["pay"].items(
            ) if k[idx] == valor and k[0] in ruins)
            fora = somar(h for k, h in d["pay"].items(
            ) if k[idx] == valor and k[0] not in ruins)
            linhas.append({"valor": valor, "n_fora": sum(fora.values()), "p95_fora": percentil(fora, 95),
                           "n_dentro": sum(dentro.values()), "p95_dentro": percentil(dentro, 95)})
        cortes[nome] = linhas

    atacantes = []
    for ip, a in sorted(d["ips"].items(), key=lambda kv: -sum(kv[1]["eventos"].values())):
        atacantes.append({
            "ip": ip, "pais": a["paises"].most_common(1)[0][0], "n": sum(a["eventos"].values()),
            "agente": a["agentes"].most_common(1)[0][0],
            "rota": a["rotas"].most_common(1)[0][0],
            "eventos": dict(a["eventos"]), "de": a["de"], "ate": a["ate"],
            "logins_ok": d["auth_ip"].get(ip, {}).get("user_login_success", 0),
        })

    # falhas de autenticação: IPs atacantes x demais usuários
    origens = {True: Counter(), False: Counter()}
    for ip, ev in d["auth_ip"].items():
        o = origens[ip in d["ips"]]
        o["ips"] += 1
        o["falhas"] += ev["authentication_failed"]
        o["limitadas"] += ev["rate_limit_exceeded"]
        o["sucessos"] += ev["user_login_success"]
        o["max_falhas_ip"] = max(
            o["max_falhas_ip"], ev["authentication_failed"])
    autenticacao = {"atacantes": origens[True], "demais": origens[False]}
    rotas = [{"rota": rota, "n": c["n"], "e4": c["e4"], "e5": c["e5"]}
             for rota, c in sorted(d["rotas"].items(), key=lambda kv: -kv[1]["n"])]

    receita_min = Counter()
    for valor, m in d["pedidos"].values():
        receita_min[m] += round(valor * 100)
    receita = sum(receita_min.values()) / 100

    m0, m1 = min(d["minuto"]), max(d["minuto"])
    eixo = range(m0, m1 + 1)
    vazio = Counter()
    def col(chave): return [d["minuto"].get(m, vazio)[chave] for m in eixo]
    series = {
        "n": col("n"), "e5": col("e5"), "e4": col("e4"),
        "bruta": col("waf_auth"), "web": col("waf_web"),
        "compras": col("ev:purchase_completed"),
        "perdidos": col("ev:checkout_payment_failed"),
        "receita": [receita_min[m] / 100 for m in eixo],
        "serv": {s: col("s:" + s) for s in servicos},
        "p95": {s: [p95.get((m, s)) for m in eixo] for s in servicos},
    }

    total = d["total"]
    e5 = sum(n for (_, st), n in d["servico_status"].items() if st >= 500)
    e4 = sum(n for (_, st),
             n in d["servico_status"].items() if 400 <= st < 500)
    pico = max(d["minuto"], key=lambda m: d["minuto"][m]["n"])
    return {
        "meta": {"arquivo": Path(arquivo).name, "dataset": ", ".join(sorted(d["dataset"])),
                 "autor": "Nicolas Pereira Dias", "matricula": "20231035000360",
                 "de": d["primeiro"][1], "ate": d["ultimo"][1], "m0": m0, "invalidas": d["invalidas"],
                 "compras_repetidas": d["compras_repetidas"]},
        "kpi": {"eventos": total, "e5": e5, "e4": e4, "receita": receita, "pedidos": len(d["pedidos"]),
                "perdidos": sum(series["perdidos"]), "pico_min": pico, "pico_n": d["minuto"][pico]["n"],
                "media_min": total / len(eixo)},
        "servicos": servicos, "status": status,
        "servico_status": {s: {st: d["servico_status"][s, st] for st in status} for s in servicos},
        "eventos": [{"servico": k[0], "evento": k[1], "status": k[2], "level": k[3], "n": n}
                    for k, n in sorted(d["servico_evento"].items())],
        "latencia": latencia, "cortes": cortes, "series": series,
        "incidentes": incidentes, "atacantes": atacantes,
        "transacoes": transacoes(d, ruins),
        "autenticacao": autenticacao, "rotas": rotas,
    }


GUIA = """\
// Arquivo gerado por analise.py. Não edite à mão: rode o script de novo.
// Autor: Nicolas Pereira Dias | Matrícula: 20231035000360
//
//   meta          origem, autoria e período dos dados (m0 = primeiro minuto, em minutos desde 1970)
//   kpi           indicadores do topo da página
//   servicos, status, servico_status, eventos   contagens por serviço, status HTTP e evento
//   latencia      [p50, p95, p99] em ms por serviço: geral, normal e durante incidente
//   cortes        latência do pagamento por instância e por rota
//   series        um valor por minuto; cada linha das listas longas cobre 60 minutos
//   incidentes    início (ini) e fim em minutos desde 1970, serviços e evidência (ev)
//   atacantes     IPs que geraram eventos no WAF
//   transacoes    funil do checkout e exemplo de transação com falha
//   autenticacao  falhas de login: IPs atacantes e demais usuários
//   rotas         total de eventos e erros por rota

"""


def formatar(valor, nivel=0, largura=100, por_linha=60):
    """JSON indentado: o que é curto fica em uma linha; listas de números, 60 por linha."""
    compacto = json.dumps(valor, ensure_ascii=False)
    if len(compacto) + 2 * nivel <= largura or not isinstance(valor, (dict, list)):
        return compacto
    recuo, fecha = "  " * (nivel + 1), "  " * nivel
    if isinstance(valor, dict):
        itens = [
            f"{json.dumps(str(k), ensure_ascii=False)}: {formatar(v, nivel + 1)}" for k, v in valor.items()]
    elif any(isinstance(v, (dict, list)) for v in valor):
        itens = [formatar(v, nivel + 1) for v in valor]
    else:
        itens = [", ".join(json.dumps(v, ensure_ascii=False) for v in valor[i:i + por_linha])
                 for i in range(0, len(valor), por_linha)]
    abre, fim = "{}" if isinstance(valor, dict) else "[]"
    return abre + "\n" + ",\n".join(recuo + item for item in itens) + "\n" + fecha + fim


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("arquivo", nargs="?", default=str(PADRAO))
    ap.add_argument("-o", "--saida", default=str(PASTA / "dados.js"))
    args = ap.parse_args()

    dados = resumir(ler(args.arquivo), args.arquivo)
    Path(args.saida).write_text(
        f"{GUIA}window.DADOS = {formatar(dados)};\n", encoding="utf-8")

    k = dados["kpi"]
    print(
        f"{k['eventos']:,} eventos | {dados['meta']['de']} a {dados['meta']['ate']}")
    print(
        f"5xx {k['e5']:,} | 4xx {k['e4']:,} | pedidos {k['pedidos']:,} | receita R$ {k['receita']:,.2f}")
    print("incidentes:", dict(Counter(i["tipo"] for i in dados["incidentes"])))
    print("dados:", args.saida, "| abra o dashboard.html")


if __name__ == "__main__":
    main()
Analisando
