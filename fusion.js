/* ================================================================
   FUSIÓN DE CAMBIOS
   Junta lo que ha cambiado cada persona a partir de la misma base:
     base  = lo último que esta pestaña y la nube tenían igual
     mio   = lo que hay ahora en esta pestaña
     nube  = lo que hay ahora en la nube
   Lo que solo ha tocado uno se conserva. Si los dos han tocado lo
   mismo, gana «mio», que es quien guarda el último.
   Los tres estados tienen que estar en la misma semana de inicio.
   Sin dependencias: se prueba con node (nube/prueba-fusion.js).
   ================================================================ */
const Fusion = (() => {
  const canon = v => Array.isArray(v) ? "[" + v.map(canon).join(",") + "]"
    : v && typeof v === "object"
      ? "{" + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}"
      : v === undefined ? "null" : JSON.stringify(v);
  const igual = (a, b) => a === b || canon(a) === canon(b);
  const esObj = v => v && typeof v === "object" && !Array.isArray(v);
  const porSemanas = v => Array.isArray(v) && v.length > 0 && v.every(x => typeof x === "number");

  /* Un valor: campo a campo en los objetos, semana a semana en la demanda */
  function valor(b, m, n) {
    if (igual(m, b)) return n;
    if (igual(n, b)) return m;
    if (esObj(m) && esObj(n)) {
      const B = esObj(b) ? b : {}, out = {};
      new Set([...Object.keys(n), ...Object.keys(m)]).forEach(k => {
        const v = valor(B[k], m[k], n[k]);
        if (v !== undefined) out[k] = v;
      });
      return out;
    }
    if (porSemanas(b) && porSemanas(m) && porSemanas(n) && b.length === m.length && b.length === n.length)
      return n.map((x, i) => valor(b[i], m[i], x));
    return m;
  }

  /* Una lista con clave. Si alguien borra un elemento, queda borrado aunque otro lo haya editado. */
  function lista(b, m, n, clave, junta) {
    const mapa = l => new Map((l || []).map(x => [clave(x), x]));
    const B = mapa(b), M = mapa(m), N = mapa(n), out = [];
    N.forEach((x, k) => {
      if (M.has(k)) out.push(junta(B.get(k), M.get(k), x));
      else if (!B.has(k)) out.push(x);              // lo ha añadido otra persona
    });
    M.forEach((x, k) => { if (!N.has(k) && !B.has(k)) out.push(x) });   // lo he añadido yo
    return out;
  }
  const entero = (b, m, n) => igual(m, b) ? n : m;

  /* El plan se junta por persona: sus bloques van siempre juntos, así nadie queda en dos sitios */
  function asignaciones(b, m, n) {
    const porSup = l => {
      const o = new Map();
      (l || []).forEach(x => { if (!o.has(x.sid)) o.set(x.sid, []); o.get(x.sid).push(x) });
      return o;
    };
    const orden = l => [...(l || [])].map(canon).sort();
    const B = porSup(b), M = porSup(m), N = porSup(n);
    /* se respeta el orden de la nube: quien no cambia se queda donde estaba */
    const mios = new Set([...new Set([...B.keys(), ...M.keys()])].filter(s => !igual(orden(M.get(s)), orden(B.get(s)))));
    const puestos = new Set(), out = [];
    const pon = s => { if (!puestos.has(s)) { puestos.add(s); out.push(...(M.get(s) || [])) } };
    (n || []).forEach(x => mios.has(x.sid) ? pon(x.sid) : out.push(x));
    mios.forEach(pon);
    return out;
  }

  function fusionar(b, m, n) {
    const x = {
      supervisores: lista(b.supervisores, m.supervisores, n.supervisores, s => s.id, valor),
      proyectos: lista(b.proyectos, m.proyectos, n.proyectos, p => p.id, valor),
      restricciones: lista(b.restricciones, m.restricciones, n.restricciones, r => r.id, entero),
      historial: lista(b.historial, m.historial, n.historial, canon, entero),
      config: valor(b.config, m.config, n.config),
    };
    const resto = ({ asignaciones, liberadas, dias, ...r }) => r;
    const pb = resto(b.plan), pm = resto(m.plan), pn = resto(n.plan);
    x.plan = Object.assign({}, valor(pb, pm, pn), {
      asignaciones: asignaciones(b.plan.asignaciones, m.plan.asignaciones, n.plan.asignaciones),
      liberadas: lista(b.plan.liberadas, m.plan.liberadas, n.plan.liberadas, canon, entero),
    });
    /* los días sueltos, día a día y persona a persona */
    if (b.plan.dias || m.plan.dias || n.plan.dias)
      x.plan.dias = lista(b.plan.dias, m.plan.dias, n.plan.dias, d => d.sid + "|" + d.f, entero);
    /* la bolsa (EUROPA) va siempre la última, también si se ha añadido un proyecto */
    x.proyectos = x.proyectos.filter(p => !p.bolsa).concat(x.proyectos.filter(p => p.bolsa));
    /* nada puede apuntar a alguien o a un proyecto que otra persona ha borrado */
    const S = new Set(x.supervisores.map(s => s.id)), P = new Set(x.proyectos.map(p => p.id));
    const vale = o => S.has(o.sid) && P.has(o.pid);
    x.plan.asignaciones = x.plan.asignaciones.filter(vale);
    x.plan.liberadas = x.plan.liberadas.filter(vale);
    if (x.plan.dias) x.plan.dias = x.plan.dias.filter(d => S.has(d.sid) && (!d.pid || P.has(d.pid) || d.nombre));
    x.restricciones = x.restricciones.filter(r => (r.ambito === "supervisor" ? S : P).has(r.ref));
    x.supervisores = x.supervisores.map(s => (s.prefs || []).some(f => f.tipo === "proyecto" && !P.has(f.valor))
      ? { ...s, prefs: s.prefs.filter(f => f.tipo !== "proyecto" || P.has(f.valor)) } : s);
    return x;
  }

  /* Qué supervisores, proyectos y reglas cambian de un estado a otro, por su nombre */
  function resumen(a, b) {
    const nombres = new Set();
    const nomS = id => ((b.supervisores.find(s => s.id === id) || a.supervisores.find(s => s.id === id) || {}).nombre) || id;
    const nomP = id => ((b.proyectos.find(p => p.id === id) || a.proyectos.find(p => p.id === id) || {}).nombre) || id;
    const dif = (l1, l2, clave, nom) => {
      const A = new Map(l1.map(x => [clave(x), x])), B = new Map(l2.map(x => [clave(x), x]));
      new Set([...A.keys(), ...B.keys()]).forEach(k => {
        if (!A.has(k) || !B.has(k) || !igual(A.get(k), B.get(k))) nombres.add(nom(k, B.get(k) || A.get(k)));
      });
    };
    dif(a.supervisores, b.supervisores, s => s.id, nomS);
    dif(a.proyectos, b.proyectos, p => p.id, nomP);
    dif(a.restricciones, b.restricciones, r => r.id, (k, r) => r.ambito === "supervisor" ? nomS(r.ref) : nomP(r.ref));
    const cuadro = e => {
      const o = {};
      e.plan.asignaciones.forEach(x => (o[x.sid] = o[x.sid] || []).push(canon(x)));
      return Object.keys(o).map(sid => ({ sid, v: o[sid].sort() }));
    };
    dif(cuadro(a), cuadro(b), x => x.sid, nomS);
    dif(a.plan.liberadas, b.plan.liberadas, canon, (k, x) => nomS(x.sid));
    dif(a.plan.dias || [], b.plan.dias || [], d => d.sid + "|" + d.f, (k, d) => nomS(d.sid));
    if (!igual(a.config, b.config)) nombres.add("las reglas generales");
    return [...nombres];
  }

  return { fusionar, resumen, igual, canon };
})();
if (typeof module !== "undefined") module.exports = Fusion;
