"use strict";
const D = window.DADOS;
if (!D) {
  document.body.innerHTML = '<div style="padding:32px;font-family:system-ui"><h2>dados.js não encontrado</h2><p>Execute <code>python analise.py</code> na pasta do projeto para gerar o arquivo <code>dados.js</code>.</p></div>';
  throw new Error("dados.js ausente");
}

const $ = id => document.getElementById(id);
const esc = v => String(v).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const num = (v, c = 0) => v == null ? "—" : v.toLocaleString("pt-BR", { minimumFractionDigits: c, maximumFractionDigits: c });
const brl = v => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pct = (a, b, c = 2) => b ? num(100 * a / b, c) + "%" : "—";
const quando = m => {
  const d = new Date(m * 6e4).toISOString();
  return d.slice(8, 10) + "/" + d.slice(5, 7) + " " + d.slice(11, 16);
};
const hora = m => new Date(m * 6e4).toISOString().slice(11, 16);

const TIPOS = {
  pagamento: "Degradação do pagamento",
  catalogo: "Timeout de banco no catálogo",
  forca_bruta: "Força bruta no login",
  ataque_web: "Ataque web (SQLi / traversal)"
};
const nomeTipo = t => TIPOS[t] || "Latência alta: " + t.slice(4);
const classeBadge = t => TIPOS[t] ? `badge badge-${t}` : "badge badge-outro";

function tabela(id, cab, linhas, numericas = []) {
  const cl = i => numericas.includes(i) ? ' class="n"' : "";
  $(id).innerHTML =
    "<table><thead><tr>" +
    cab.map((c, i) => `<th${cl(i)}>${c}</th>`).join("") +
    "</tr></thead><tbody>" +
    (linhas.length
      ? linhas.map(l => "<tr>" + l.map((c, i) => `<td${cl(i)}>${c}</td>`).join("") + "</tr>").join("")
      : `<tr><td colspan="${cab.length}" class="sub">Nenhum registro encontrado para este filtro.</td></tr>`) +
    "</tbody></table>";
}

/* ---------- tema claro / escuro e menu móvel ---------- */
(function initChrome() {
  const root = document.documentElement;
  const saved = localStorage.getItem("loglab_theme");
  if (saved === "dark") root.dataset.theme = "dark";
  const syncLabel = () => {
    $("themeLabel").textContent = root.dataset.theme === "dark" ? "Modo claro" : "Modo escuro";
  };
  syncLabel();
  $("btnTheme").onclick = () => {
    if (root.dataset.theme === "dark") {
      delete root.dataset.theme;
      localStorage.setItem("loglab_theme", "light");
    } else {
      root.dataset.theme = "dark";
      localStorage.setItem("loglab_theme", "dark");
    }
    syncLabel();
    desenhar();
  };

  const sidebar = $("sidebar"), backdrop = $("backdrop");
  const fecharMenu = () => { sidebar.classList.remove("open"); backdrop.classList.remove("show"); };
  $("menuToggle").onclick = () => {
    sidebar.classList.toggle("open");
    backdrop.classList.toggle("show");
  };
  backdrop.onclick = fecharMenu;
  $("sideNav").querySelectorAll("a").forEach(a => a.addEventListener("click", fecharMenu));

  // Scroll-spy simples para destacar seção ativa na sidebar
  const links = [...$("sideNav").querySelectorAll(".nav-link")];
  const secoes = links.map(a => $(a.dataset.sec)).filter(Boolean);
  const atualizarAtivo = () => {
    let atual = secoes[0]?.id;
    for (const sec of secoes) {
      if (sec.getBoundingClientRect().top <= 130) atual = sec.id;
    }
    links.forEach(a => a.classList.toggle("active", a.dataset.sec === atual));
  };
  addEventListener("scroll", atualizarAtivo, { passive: true });
})();

/* ---------- cabeçalho, autoria e KPIs ---------- */
const K = D.kpi, S = D.series, M0 = D.meta.m0, N = S.n.length, T = D.transacoes;
const autor = D.meta.autor || "Nicolas Pereira Dias";
const matricula = D.meta.matricula || "20231035000360";

$("autorNome").textContent = autor;
$("autorMat").textContent = matricula;
$("datasetBadge").textContent = D.meta.dataset || "ds_f15037cc1cd0";
$("arquivoOrigem").textContent = D.meta.arquivo || "ecommerce_ds_f15037cc1cd0.jsonl.gz";
$("badgeInc").textContent = num(D.incidentes.length);

const volume = K.eventos >= 1e6
  ? num(K.eventos / 1e6, K.eventos % 1e6 ? 1 : 0) + (K.eventos >= 2e6 ? " milhões de" : " milhão de")
  : num(K.eventos / 1e3) + " mil";
$("base").textContent = `Base: ${volume} eventos (dados sintéticos)`;
$("meta").textContent = `${quando(M0)} a ${quando(M0 + N - 1)} UTC`;

const ticket = K.receita / (K.pedidos || 1);
$("kpis").innerHTML = [
  ["Eventos processados", num(K.eventos), `média ${num(K.media_min)}/min · pico ${num(K.pico_n)} em ${quando(K.pico_min)}`, "var(--s1)"],
  ["Erros 5xx", pct(K.e5, K.eventos), `${num(K.e5)} eventos de falha interna/gateway`, "var(--danger)"],
  ["Respostas 4xx", pct(K.e4, K.eventos), `${num(K.e4)} eventos (inclui bloqueios WAF)`, "var(--warn)"],
  ["Receita concluída", brl(K.receita), `${num(K.pedidos)} pedidos · ticket médio ${brl(ticket)}`, "var(--ok)"],
  ["Checkouts perdidos", num(K.perdidos), `perda estimada: ${brl(K.perdidos * ticket)}`, "var(--violet)"]
].map(([titulo, valor, detalhe, cor]) =>
  `<div class="kpi" style="--accent:${cor}"><span class="kpi-label">${titulo}</span><strong class="kpi-val">${valor}</strong><span class="kpi-sub">${detalhe}</span></div>`
).join("");

/* ---------- diagnóstico executivo ---------- */
(function montarConclusoes() {
  const de = t => D.incidentes.filter(i => i.tipo === t);
  const dur = l => l.reduce((a, i) => a + i.fim - i.ini, 0);
  const itens = [];

  const p = de("pagamento"), f = T.funil;
  if (p.length) {
    itens.push([
      "Pagamento degradado",
      `${p.length} janelas (${num(dur(p))} min no total). O p95 atinge ${num(Math.max(...p.map(i => i.p95)))} ms frente a ${num(p[0].base)} ms típicos. A conversão do checkout cai de ${pct(f.normal.purchase_completed || 0, f.normal.iniciados, 1)} para ${pct(f.degradado.purchase_completed || 0, f.degradado.iniciados, 1)}. A lentidão ocorre em todas as instâncias e rotas de cobrança, indicando dependência externa/provedor.`,
      "var(--danger)",
      `${p.length} janelas`
    ]);
  }

  const c = de("catalogo");
  if (c.length) {
    itens.push([
      "Catálogo com timeout de banco",
      `${c.length} janelas (${num(dur(c))} min). O p95 chega a ${num(Math.max(...c.map(i => i.p95)))} ms contra ${num(c[0].base)} ms típicos, acompanhado de erros 503 <code>database_connection_timeout</code>.`,
      "var(--warn)",
      `${c.length} janelas`
    ]);
  }

  const b = de("forca_bruta"), ips = D.atacantes.filter(a => a.eventos.authentication_failed);
  if (b.length) {
    itens.push([
      "Força bruta / credential stuffing",
      `${b.length} rajadas em <code>/auth/login</code> vindas de ${ips.map(a => `${esc(a.ip)} (${esc(a.pais)})`).join(" e ")}. ${ips.some(a => a.logins_ok) ? "<strong>Houve login bem-sucedido a partir desses IPs: investigar contas.</strong>" : "Nenhum login bem-sucedido foi registrado para esses IPs."}`,
      "var(--s1)",
      `${b.length} rajadas`
    ]);
  }

  const w = de("ataque_web"), ipw = D.atacantes.filter(a => a.eventos.request_blocked);
  if (w.length) {
    itens.push([
      "Ataques web bloqueados",
      `${w.length} rajadas de ${ipw.map(a => `${esc(a.ip)} (<code>${esc(a.agente)}</code>)`).join(" e ")}: tentativas de SQL injection e path traversal barradas com status 403 no WAF.`,
      "var(--violet)",
      `${w.length} rajadas`
    ]);
  }

  for (const t of new Set(D.incidentes.map(i => i.tipo).filter(t => t.startsWith("lat:")))) {
    itens.push([nomeTipo(t), `${de(t).length} janelas detectadas acima de 3× o p95 típico.`, "var(--warn)", `${de(t).length} janelas`]);
  }

  const horas = {};
  S.n.forEach((v, i) => (horas[Math.floor((M0 + i) % 1440 / 60)] ||= []).push(v));
  const med = Object.entries(horas).map(([h, a]) => [+h, a.sort((x, y) => x - y)[a.length >> 1]]);
  if (med.length >= 12) {
    const piso = Math.min(...med.map(x => x[1])), altas = med.filter(x => x[1] > 1.2 * piso);
    if (altas.length) {
      const hs = altas.map(x => x[0]).sort((a, b) => a - b);
      const pico = altas.reduce((a, x) => a + x[1], 0) / altas.length;
      itens.unshift([
        "Pico diário de tráfego",
        `Das ${hs[0]}h às ${hs[hs.length - 1] + 1}h UTC o volume típico é de cerca de ${num(pico)} eventos/min, ${num(100 * (pico / piso - 1))}% acima do restante do dia (${num(piso)}/min).`,
        "var(--ok)",
        "Sazonalidade"
      ]);
    }
  } else {
    itens.unshift([
      "Perfil de carga do período",
      `O recorte analisado cobre ${num(N)} minutos (${quando(M0)} a ${quando(M0 + N - 1)} UTC), com média de ${num(K.media_min)} eventos/min e pico de ${num(K.pico_n)} eventos em ${quando(K.pico_min)} UTC.`,
      "var(--ok)",
      `${num(N)} min`
    ]);
  }

  $("conclusoes").innerHTML = itens.map(([titulo, texto, cor, tag]) =>
    `<article class="insight-card" style="--accent:${cor}"><h3><span>${titulo}</span><span class="panel-tag">${tag}</span></h3><p>${texto}</p></article>`
  ).join("");

  $("qualidade").innerHTML =
    `<strong>Critérios e integridade:</strong> minuto com p95 &gt; 3× a mediana típica ou ≥ 10 eventos maliciosos no WAF (tolerância de 1 min para agrupar). ` +
    `Qualidade do log: <strong>${num(D.meta.invalidas)}</strong> linhas inválidas · <strong>${num(D.meta.compras_repetidas)}</strong> compras duplicadas · <strong>${num(T.falhas_sem_estorno)}</strong> falhas de pagamento sem estorno de estoque.`;
})();

/* ---------- gráficos temporais SVG ---------- */
let ini = 0, fim = N;
let chartSeq = 0;
const dica = $("dica");

function agrupar(serie, passo, modo) {
  const out = [];
  for (let i = ini; i < fim; i += passo) {
    let soma = 0, max = null;
    for (let j = i; j < Math.min(i + passo, fim); j++) {
      const v = serie[j];
      if (v == null) continue;
      soma += v;
      if (max == null || v > max) max = v;
    }
    out.push(modo === "max" ? max : soma);
  }
  return out;
}

function teto(v) {
  if (!v) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 8, 10].map(f => f * p).find(x => x >= v);
}

function grafico(el, series, passo, faixas, fmt, altura = 190) {
  const caixa = typeof el === "string" ? $(el) : el;
  const W = Math.max(280, caixa.clientWidth), H = altura, L = 58, R = 10, Tp = 10, B = 24;
  const n = series[0].v.length;
  const max = teto(Math.max(0, ...series.flatMap(s => s.v.filter(v => v != null))));
  const x = i => L + (n < 2 ? 0 : i * (W - L - R) / (n - 1));
  const y = v => Tp + (H - Tp - B) * (1 - v / max);
  const xm = m => L + (m - M0 - ini) / Math.max(1, fim - ini) * (W - L - R);
  const gid = "grad_" + (++chartSeq);

  let defs = "";
  series.forEach((sr, idx) => {
    defs += `<linearGradient id="${gid}_${idx}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(${sr.cor})" stop-opacity="0.22"/><stop offset="100%" stop-color="var(${sr.cor})" stop-opacity="0.0"/></linearGradient>`;
  });

  let s = `<defs>${defs}</defs>`;
  const sombra = D.incidentes.filter(i => faixas.includes(i.tipo) && i.fim > M0 + ini && i.ini < M0 + fim);
  for (const i of sombra) {
    const a = Math.max(L, xm(i.ini)), b = Math.min(W - R, xm(i.fim));
    s += `<rect x="${a}" y="${Tp}" width="${Math.max(2, b - a)}" height="${H - Tp - B}" fill="var(--band)"/>`;
  }

  for (const f of [0, 0.5, 1]) {
    const yy = y(max * f);
    s += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="var(${f ? "--grid" : "--axis"})" ${f ? 'stroke-dasharray="3 3"' : ""}/>` +
      `<text x="${L - 8}" y="${yy + 4}" text-anchor="end">${fmt(max * f)}</text>`;
  }

  const longo = fim - ini > 1440;
  const marcas = W < 440 ? 4 : 6;
  for (let k = 0; k < marcas; k++) {
    const m = M0 + ini + Math.round(k * (fim - ini - 1) / (marcas - 1));
    s += `<text x="${xm(m)}" y="${H - 5}" text-anchor="${k === 0 ? "start" : k === marcas - 1 ? "end" : "middle"}">${longo ? quando(m).slice(0, 5) + " " + hora(m).slice(0, 2) + "h" : hora(m)}</text>`;
  }

  series.forEach((sr, idx) => {
    let d = "", area = "", solto = true, segStart = null, lastX = null;
    const baseY = y(0).toFixed(1);
    const fecharArea = () => {
      if (segStart != null && lastX != null) {
        area += `L${lastX} ${baseY}L${segStart} ${baseY}Z`;
        segStart = null;
      }
    };
    sr.v.forEach((v, i) => {
      if (v == null) {
        fecharArea();
        solto = true;
        return;
      }
      const px = x(i).toFixed(1), py = y(v).toFixed(1);
      d += (solto ? "M" : "L") + px + " " + py;
      if (series.length === 1) {
        if (solto) {
          area += `M${px} ${py}`;
          segStart = px;
        } else {
          area += `L${px} ${py}`;
        }
        lastX = px;
      }
      solto = false;
    });
    if (series.length === 1) fecharArea();
    if (area) s += `<path d="${area}" fill="url(#${gid}_${idx})"/>`;
    s += `<path d="${d}" fill="none" stroke="var(${sr.cor})" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  });

  const leg = [];
  if (series.length > 1) leg.push(...series.map(sr => `<span><i style="background:var(${sr.cor})"></i>${sr.nome}</span>`));
  if (faixas.length) leg.push(`<span><i class="faixa"></i>Incidente: ${faixas.map(nomeTipo).join(", ").toLowerCase()}</span>`);

  const pontos = series.map((sr, idx) => `<circle class="pt" data-i="${idx}" r="3.8" fill="var(${sr.cor})" stroke="var(--surface)" stroke-width="1.8" visibility="hidden"/>`).join("");
  caixa.innerHTML =
    (leg.length ? `<div class="legenda">${leg.join("")}</div>` : "") +
    `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${series.map(sr => sr.nome).join(", ")}">${s}<line class="cursor" y1="${Tp}" y2="${H - B}" stroke="var(--ink2)" stroke-dasharray="3 3" visibility="hidden"/>${pontos}</svg>`;

  const svg = caixa.querySelector("svg");
  const cursor = svg.querySelector(".cursor");
  const pts = [...svg.querySelectorAll(".pt")];

  svg.onpointermove = e => {
    const r = svg.getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) * W / r.width - L) / (W - L - R) * (n - 1))));
    const cx = x(i);
    cursor.setAttribute("x1", cx);
    cursor.setAttribute("x2", cx);
    cursor.setAttribute("visibility", "visible");
    pts.forEach((pt, idx) => {
      const v = series[idx].v[i];
      if (v == null) {
        pt.setAttribute("visibility", "hidden");
      } else {
        pt.setAttribute("cx", cx);
        pt.setAttribute("cy", y(v));
        pt.setAttribute("visibility", "visible");
      }
    });
    const m = M0 + ini + i * passo;
    dica.innerHTML =
      `<strong>${quando(m)}${passo > 1 ? " – " + hora(Math.min(m + passo, M0 + fim)) : ""} UTC</strong><br>` +
      series.map(sr => `${sr.nome}: <strong>${sr.v[i] == null ? "sem dados" : fmt(sr.v[i])}</strong>`).join("<br>");
    dica.style.display = "block";
    dica.style.left = Math.min(e.clientX + 14, innerWidth - dica.offsetWidth - 10) + "px";
    dica.style.top = Math.min(e.clientY + 14, innerHeight - dica.offsetHeight - 10) + "px";
  };
  svg.onpointerleave = () => {
    dica.style.display = "none";
    cursor.setAttribute("visibility", "hidden");
    pts.forEach(pt => pt.setAttribute("visibility", "hidden"));
  };
}

function listarPeriodos() {
  const linhas = [];
  let maior = null;
  for (let h = Math.floor((M0 + ini) / 60); h * 60 < M0 + fim; h++) {
    const a = Math.max(ini, h * 60 - M0), b = Math.min(fim, (h + 1) * 60 - M0);
    const t = s => s.slice(a, b).reduce((x, y) => x + y, 0);
    const n = t(S.n), e5 = t(S.e5);
    if (!maior || n > maior[1]) maior = [h * 60, n];
    linhas.push([
      `<span class="mono-chip">${quando(h * 60)}</span>`,
      num(n),
      ...D.servicos.map(s => num(t(S.serv[s]))),
      num(t(S.e4)),
      num(e5),
      pct(e5, n),
      brl(t(S.receita))
    ]);
  }
  tabela(
    "tabPeriodo",
    ["Hora (UTC)", "Total", ...D.servicos.map(esc), "4xx", "5xx", "Taxa 5xx", "Receita"],
    linhas,
    Array.from({ length: D.servicos.length + 5 }, (_, i) => i + 1)
  );
  $("picos").textContent = `Segue a janela selecionada no topo. Hora de maior tráfego: ${quando(maior[0])} UTC (${num(maior[1])} eventos). Horas nas extremidades podem ser parciais.`;
}

function desenhar() {
  listarPeriodos();
  const passo = Math.max(1, Math.ceil((fim - ini) / 360));
  $("gran").textContent = `${passo} min/ponto`;
  $("btnResetZoom").hidden = (ini === 0 && fim === N);

  const soma = s => agrupar(s, passo, "soma");
  const tot = soma(S.n), e5 = soma(S.e5);
  const inteiro = v => num(v);

  grafico("gTrafego", [{ nome: "Eventos", cor: "--s1", v: tot }], passo, ["pagamento"], inteiro);
  grafico("gErro", [{ nome: "Taxa 5xx", cor: "--danger", v: e5.map((v, i) => tot[i] ? 100 * v / tot[i] : null) }], passo, ["pagamento", "catalogo"], v => num(v, 1) + "%");
  grafico("gSeg", [{ nome: "Força bruta (login)", cor: "--s1", v: soma(S.bruta) }, { nome: "Ataque web", cor: "--violet", v: soma(S.web) }], passo, [], inteiro);
  grafico("gReceita", [{ nome: "Receita", cor: "--ok", v: soma(S.receita) }], passo, ["pagamento"], v => "R$ " + (v >= 1000 ? num(v / 1000, v >= 10000 ? 0 : 1) + " mil" : num(v)));
  grafico("gPerdidos", [{ nome: "Checkouts perdidos", cor: "--danger", v: soma(S.perdidos) }], passo, ["pagamento"], v => num(v, v % 1 ? 1 : 0));

  const faixaDe = { "payment-gateway": ["pagamento"], "checkout-service": ["pagamento"], "catalog-api": ["catalogo"] };
  if (!$("gLat").children.length) {
    $("gLat").innerHTML = D.latencia.map(l => {
      const temInc = l.incidente != null;
      const pico = temInc ? `${num(l.incidente[1])} ms p95` : `${num(l.normal[1])} ms p95`;
      return `<article class="panel"><div class="panel-head"><h3>${esc(l.servico)}</h3><span class="panel-tag ${temInc ? "tag-warn" : ""}">${pico}</span></div><div class="chart-host" data-s="${esc(l.servico)}"></div></article>`;
    }).join("");
  }
  for (const el of $("gLat").querySelectorAll("[data-s]")) {
    const s = el.dataset.s;
    const cor = faixaDe[s] ? "--warn" : "--s2";
    grafico(el, [{ nome: "p95", cor, v: agrupar(S.p95[s], passo, "max") }], passo, faixaDe[s] || [], v => num(v) + " ms", 140);
  }
}

/* ---------- filtro de período e zoom ---------- */
(function initPeriodo() {
  const op = [["0," + N, "Período completo"]];
  const d0 = Math.floor(M0 / 1440), d1 = Math.floor((M0 + N - 1) / 1440);
  if (d1 > d0) {
    for (let d = d0; d <= d1; d++) {
      op.push([Math.max(0, d * 1440 - M0) + "," + Math.min(N, (d + 1) * 1440 - M0), "Dia " + quando(d * 1440).slice(0, 5)]);
    }
  } else {
    for (let h = Math.floor(M0 / 60); h * 60 < M0 + N; h++) {
      op.push([Math.max(0, h * 60 - M0) + "," + Math.min(N, (h + 1) * 60 - M0), hora(h * 60) + " – " + hora((h + 1) * 60) + " UTC"]);
    }
  }
  $("fper").innerHTML = op.map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
  $("fper").onchange = e => {
    [ini, fim] = e.target.value.split(",").map(Number);
    $("fper").querySelector("[data-zoom]")?.remove();
    desenhar();
  };
  $("btnResetZoom").onclick = () => {
    ini = 0; fim = N;
    $("fper").querySelector("[data-zoom]")?.remove();
    $("fper").value = "0," + N;
    desenhar();
  };
})();

function aproximar(inc) {
  const folga = 10;
  ini = Math.max(0, inc.ini - M0 - folga);
  fim = Math.min(N, inc.fim - M0 + folga);
  $("fper").querySelector("[data-zoom]")?.remove();
  const o = new Option(`Incidente ${quando(inc.ini)} (±${folga} min)`, `${ini},${fim}`, true, true);
  o.dataset.zoom = 1;
  $("fper").add(o);
  desenhar();
  $("trafego").scrollIntoView({ behavior: "smooth" });
}

/* ---------- registro de incidentes ---------- */
function listarIncidentes() {
  const t = $("ftipo").value;
  const q = $("fbusca").value.trim().toLowerCase();
  const l = D.incidentes.filter(i => {
    if (t && i.tipo !== t) return false;
    if (!q) return true;
    const alvo = `${nomeTipo(i.tipo)} ${i.servicos} ${i.ev} ${quando(i.ini)}`.toLowerCase();
    return alvo.includes(q);
  });
  $("nInc").textContent = `${num(l.length)} de ${num(D.incidentes.length)}`;
  tabela(
    "tabInc",
    ["Início", "Fim", "Duração", "Classificação", "Serviços", "Evidência"],
    l.map(i => [
      `<span class="mono-chip">${quando(i.ini)}</span>`,
      `<span class="mono-chip">${quando(i.fim)}</span>`,
      `${i.fim - i.ini} min`,
      `<span class="${classeBadge(i.tipo)}">${esc(nomeTipo(i.tipo))}</span>`,
      `<code>${esc(i.servicos)}</code>`,
      esc(i.ev)
    ]),
    [2]
  );
  $("tabInc").querySelectorAll("tbody tr").forEach((tr, k) => {
    if (!l[k]) return;
    tr.className = "clic";
    tr.tabIndex = 0;
    tr.onclick = () => aproximar(l[k]);
    tr.onkeydown = e => { if (e.key === "Enter") aproximar(l[k]); };
  });
}

$("ftipo").innerHTML = '<option value="">Todos os tipos</option>' +
  [...new Set(D.incidentes.map(i => i.tipo))].map(t => `<option value="${esc(t)}">${esc(nomeTipo(t))}</option>`).join("");
$("ftipo").onchange = listarIncidentes;
$("fbusca").oninput = listarIncidentes;
listarIncidentes();

/* ---------- barras comparativas e tabelas estáticas ---------- */
function barras(id, linhas, corFn) {
  const max = Math.max(1, ...linhas.map(l => l[1]));
  $(id).innerHTML = linhas.map(([rotulo, val, texto], idx) => {
    const cor = corFn ? corFn(rotulo, idx) : "var(--s1)";
    return `<div class="bar-row"><span>${esc(rotulo)}</span><div class="bar-track"><div class="bar-fill" style="width:${(100 * val / max).toFixed(2)}%;--bar-color:${cor}"></div></div><span class="bar-val">${texto}</span></div>`;
  }).join("");
}

const totalServ = s => Object.values(D.servico_status[s]).reduce((a, b) => a + b, 0);
const erroServ = s => Object.entries(D.servico_status[s]).reduce((a, [st, n]) => a + (st >= 500 ? n : 0), 0);

barras(
  "bServ",
  D.servicos.map(s => [s, erroServ(s), `${num(erroServ(s))} · ${pct(erroServ(s), totalServ(s), 1)}`]).sort((a, b) => b[1] - a[1]),
  () => "var(--danger)"
);

const porStatus = D.status.map(st => [st, D.servicos.reduce((a, s) => a + D.servico_status[s][st], 0)]);
barras(
  "bStatus",
  porStatus.map(([st, n]) => [String(st), n, num(n)]),
  st => +st >= 500 ? "var(--danger)" : +st >= 400 ? "var(--warn)" : "var(--ok)"
);

tabela(
  "tabMatriz",
  ["Serviço", ...D.status, "Total"],
  D.servicos.map(s => [esc(s), ...D.status.map(st => num(D.servico_status[s][st])), num(totalServ(s))]),
  D.status.map((_, i) => i + 1).concat(D.status.length + 1)
);

const tres = v => v ? v.map(x => num(x)).join(" / ") : "—";
tabela(
  "tabLat",
  ["Serviço", "Geral", "Normal", "Incidente"],
  D.latencia.map(l => {
    let incStr = tres(l.incidente);
    if (l.incidente && l.normal && l.normal[1]) {
      const fator = l.incidente[1] / l.normal[1];
      incStr += `<span class="fator-pill">${num(fator, 1)}×</span>`;
    }
    return [`<strong>${esc(l.servico)}</strong>`, tres(l.geral), tres(l.normal), incStr];
  }),
  [1, 2, 3]
);

for (const [id, k, rot] of [["tabHost", "host", "Instância"], ["tabRota", "rota", "Rota"]]) {
  tabela(
    id,
    [rot, "Normal (n)", "p95 normal", "Incidente (n)", "p95 incidente"],
    D.cortes[k].map(c => [`<code>${esc(c.valor)}</code>`, num(c.n_fora), `${num(c.p95_fora)} ms`, num(c.n_dentro), `${num(c.p95_dentro)} ms`]),
    [1, 2, 3, 4]
  );
}

tabela(
  "tabIp",
  ["IP", "País", "Eventos", "Tipo", "Rota principal", "User agent", "Primeiro", "Último", "Logins OK"],
  D.atacantes.map(a => [
    `<code>${esc(a.ip)}</code>`,
    esc(a.pais),
    num(a.n),
    Object.entries(a.eventos).map(([e, n]) => `<span class="mono-chip">${esc(e)}: ${num(n)}</span>`).join("<br>"),
    `<code>${esc(a.rota)}</code>`,
    `<code>${esc(a.agente)}</code>`,
    `<span class="mono-chip">${quando(a.de)}</span>`,
    `<span class="mono-chip">${quando(a.ate)}</span>`,
    num(a.logins_ok)
  ]),
  [2, 8]
);

tabela(
  "tabAuth",
  ["Origem", "IPs", "Falhas (401)", "Limitadas (429)", "Logins OK", "Máx. falhas/IP"],
  [["IPs atacantes", D.autenticacao.atacantes], ["Demais usuários", D.autenticacao.demais]].map(([nome, o]) =>
    [nome, ...["ips", "falhas", "limitadas", "sucessos", "max_falhas_ip"].map(k => num(o[k] || 0))]
  ),
  [1, 2, 3, 4, 5]
);

tabela(
  "tabRotas",
  ["Rota", "Eventos", "4xx", "5xx", "% erro"],
  D.rotas.map(r => [`<code>${esc(r.rota)}</code>`, num(r.n), num(r.e4), num(r.e5), pct(r.e4 + r.e5, r.n, 1)]),
  [1, 2, 3, 4]
);

tabela(
  "tabFunil",
  ["Etapa", "Normal", "%", "Degradado", "%"],
  [
    ["iniciados", "Checkouts iniciados"],
    ["stock_reserved", "Estoque reservado"],
    ["insufficient_stock", "Sem estoque"],
    ["payment_authorized", "Pagamento autorizado"],
    ["payment_gateway_timeout", "Timeout do gateway"],
    ["circuit_breaker_open", "Circuit breaker aberto"],
    ["checkout_payment_failed", "Checkout falhou no pagamento"],
    ["stock_released", "Estoque liberado"],
    ["purchase_completed", "Compra concluída"]
  ].map(([k, nome]) => {
    const a = T.funil.normal[k] || 0, b = T.funil.degradado[k] || 0;
    return [nome, num(a), pct(a, T.funil.normal.iniciados, 1), num(b), pct(b, T.funil.degradado.iniciados, 1)];
  }),
  [1, 2, 3, 4]
);

if (T.exemplo) {
  $("exTrace").innerHTML = `trace_id <code>${esc(T.exemplo.trace_id)}</code> · pedido <code>${esc(T.exemplo.pedido)}</code>`;
  const maxMs = Math.max(1, ...T.exemplo.etapas.map(e => e.ms || 0));
  $("traceWaterfall").innerHTML = T.exemplo.etapas.map(e => {
    const w = Math.max(2, Math.round(100 * (e.ms || 0) / maxMs));
    const isErr = e.status >= 400;
    return `<div class="trace-step"><span>${esc(e.servico)}</span><div class="trace-track"><div class="trace-fill ${isErr ? "err" : ""}" style="width:${w}%"></div></div><span class="bar-val">${num(e.ms)} ms</span></div>`;
  }).join("");

  tabela(
    "tabEx",
    ["Hora (UTC)", "Host", "Evento", "Status", "ms"],
    T.exemplo.etapas.map(e => [
      `<span class="mono-chip">${esc(e.ts.slice(11, 23).replace("Z", ""))}</span>`,
      `<code>${esc(e.host)}</code>`,
      esc(e.evento),
      e.status,
      num(e.ms)
    ]),
    [3, 4]
  );
} else {
  $("exTrace").textContent = "Nenhuma transação com falha em janela de degradação.";
}

desenhar();
let espera, largura = innerWidth;
addEventListener("resize", () => {
  if (innerWidth === largura) return;
  largura = innerWidth;
  clearTimeout(espera);
  espera = setTimeout(desenhar, 150);
});