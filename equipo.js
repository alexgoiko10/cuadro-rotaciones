/* ================================================================
   TABLERO COMPARTIDO
   Se carga después de la app y usa sus funciones (S, planificar, render…).
   Todo el plan va en un solo documento de la nube. Al guardar, una
   transacción lee lo último, junta los cambios (fusion.js) y escribe:
   nadie pisa lo que otra persona acaba de cambiar.
   window.CR_NUBE pone la conexión: Firebase o, en local, la de prueba.
   ================================================================ */
"use strict";
let BASE=null;            // último estado mío que ya está en la nube
let NUBE_DOC=null;        // {rev, estado, quien, cuando, ultimos}: lo último recibido
let revVista=0;           // hasta qué versión de la nube se ve en pantalla
let subiendo=false, tSubir=null, fallo=null, dejarOir=null, usuario=null, horaGuardado=null;

/* Versiones: antes de un cambio se guarda aparte el plan que había, si la última versión tiene
   más de 15 minutos o si el cambio es grande (Actualizar plan, restaurar una copia…). Duran 7 días;
   se conserva además la que estaba vigente hace justo una semana (dentroDePlazo, en la app). */
const CADA=15*60000, CAMBIO_GRANDE=8, POR_PAGINA=50;
let forzarVersion=false;

const tableroAbierto=()=>BASE!==null;
const soloDatos=e=>JSON.parse(JSON.stringify({supervisores:e.supervisores,proyectos:e.proyectos,
  restricciones:e.restricciones,plan:e.plan,config:e.config,historial:e.historial||[]}));
const leerDoc=d=>({...d,estado:soloDatos(normalizar(JSON.parse(d.json)))});
const sinSubir=()=>tableroAbierto()&&!Fusion.igual(soloDatos(S),BASE);

/* Desplaza un estado a otra semana de inicio con la misma cuenta que usa la app */
function llevarA(estado,inicio){
  const antes=S;
  try{
    S=estado;
    const base=S.config.inicio||lunesGenerado(S.plan)||inicio, d=semanasEntre(base,inicio);
    if(d) avanzarHorizonte(base,d);
    S.config.inicio=inicio;
    return soloDatos(S);
  }finally{ S=antes }
}
const inicioDe=e=>e.config.inicio||lunesGenerado(e.plan)||INICIO;
function juntar(base,mio,nube){
  const ini=[inicioDe(mio),inicioDe(nube)].sort()[1], c=e=>llevarA(soloDatos(e),ini);
  return Fusion.fusionar(c(base),c(mio),c(nube));
}

/* ---------- Guardar ---------- */
function guardarEquipo(){
  if(!tableroAbierto()) return;
  clearTimeout(tSubir); tSubir=setTimeout(subir,700);
  pintarNube();
}
async function subir(){
  clearTimeout(tSubir); tSubir=null;
  if(subiendo||!tableroAbierto()) return;
  const mio=soloDatos(S);
  if(Fusion.igual(mio,BASE)) return pintarNube();
  try{ if(QUIEN&&localStorage.getItem("cr-quien")===QUIEN) localStorage.setItem("cr-quien-de",usuario.correo) }catch(e){}
  subiendo=true; pintarNube();
  const forzar=forzarVersion;
  let nuevo=null;
  try{
    await conLimite(CR_NUBE.transaccion(d=>{
      if(!d) throw Object.assign(new Error("El tablero ya no existe."),{code:"vacio"});
      const n=leerDoc(d), junto=juntar(BASE,mio,n.estado);
      if(Fusion.igual(junto,n.estado)){ nuevo={...n}; return null }      // ya estaba subido (un reintento)
      const que=Fusion.resumen(llevarA(n.estado,inicioDe(junto)),junto);
      nuevo={rev:n.rev+1,estado:junto,quien:QUIEN||usuario.correo,
        ultimos:(n.ultimos||[]).concat(que.length?[{rev:n.rev+1,quien:QUIEN||usuario.correo,correo:usuario.correo,cuando:Date.now(),
          que:que.slice(0,12),mas:Math.max(0,que.length-12)}]:[]).slice(-60)};
      const toca=forzar||que.length>CAMBIO_GRANDE||Date.now()-(d.version||0)>CADA;
      return {doc:{rev:nuevo.rev,json:JSON.stringify(junto),quien:nuevo.quien,ultimos:nuevo.ultimos,version:toca?Date.now():d.version},guardarAnterior:toca};
    }),20000);
    misRevs.add(nuevo.rev); if(forzar) forzarVersion=false;
    BASE=mio; fallo=null; horaGuardado=Date.now();
    if(!NUBE_DOC||nuevo.rev>=NUBE_DOC.rev) NUBE_DOC=nuevo;
  }catch(e){
    if(e.code==="sin-acceso") return expulsar();
    fallo=e; console.warn("No se ha podido guardar:",e); tSubir=setTimeout(subir,5000);
  }finally{ subiendo=false }
  pintarNube(); integrar(); limpiarVersiones();
}
/* Borra las versiones de más de una semana, como mucho una vez por hora. Si las reglas publicadas
   en Firebase son las de antes, no deja: no pasa nada, en la lista tampoco salen. */
let ultimaLimpieza=0;
function limpiarVersiones(){
  if(Date.now()-ultimaLimpieza<3600000) return;
  ultimaLimpieza=Date.now();
  CR_NUBE.purgar(limiteVersiones()).catch(e=>console.warn("No se han podido borrar las versiones antiguas:",e.message));
}
const conLimite=(p,ms)=>Promise.race([p,new Promise((_,no)=>setTimeout(()=>no(Object.assign(new Error("Sin respuesta"),{code:"sin-red"})),ms))]);

/* ---------- Recibir ---------- */
/* No se repinta mientras alguien tiene una ficha abierta, arrastra o escribe: se espera a que acabe */
let ultimoToque=0;
document.addEventListener("pointerdown",()=>ultimoToque=Date.now(),true);
function ocupado(){
  if($("modal").classList.contains("on")||$("drawer").classList.contains("on")||ARR) return true;
  const e=document.activeElement;
  if(!e||e.id==="buscar") return false;
  if(e.tagName==="INPUT"&&!["checkbox","radio","button"].includes(e.type)||e.tagName==="TEXTAREA") return e.value!==e.defaultValue;
  return e.tagName==="SELECT"&&Date.now()-ultimoToque<8000;
}
function integrar(){
  if(!tableroAbierto()||!NUBE_DOC||NUBE_DOC.rev<=revVista||subiendo) return;
  if(inicioDe(NUBE_DOC.estado)>INICIO&&!sinSubir()) return location.reload();   // empezó otra semana con esta pestaña abierta
  if(ocupado()) return pintarNube();
  const mio=soloDatos(S), nuevo=juntar(BASE,mio,NUBE_DOC.estado);
  const ajenos=(NUBE_DOC.ultimos||[]).filter(u=>u.rev>revVista&&!misRevs.has(u.rev));
  BASE=NUBE_DOC.estado; revVista=NUBE_DOC.rev;
  if(!Fusion.igual(nuevo,mio)){
    S=normalizar(soloDatos(nuevo)); PLAN_PREVIO=null;
    if(SEL&&!proy(SEL)) SEL=null;
    PLAN=planificar({evaluar:true}); render();
    $("demoBanner").style.display=esEjemplo()?"":"none";
    if(ajenos.length) aviso(textoCambio(ajenos));
  }
  if(sinSubir()) guardarEquipo();
  pintarNube();
}
function textoCambio(us){
  const quien=[...new Set(us.map(u=>u.quien))].join(" y "), que=[...new Set(us.flatMap(u=>u.que))];
  const n=que.length-3+us.reduce((a,u)=>a+(u.mas||0),0);
  return `${quien}: cambios en ${que.slice(0,3).join(", ")}${n>0?` y ${n} más`:""}.`;
}
const misRevs=new Set();
setInterval(()=>{
  if(fechaISO(lunesDe(new Date()))!==INICIO&&!document.hidden&&tableroAbierto()&&!ocupado()&&!sinSubir()) return location.reload();
  integrar();
},1000);

function pintarNube(){
  let t="en vivo", c="dot";
  if(fallo){ t="sin conexión · tus cambios se guardarán al volver"; c="dot warn" }
  else if(subiendo||tSubir) t="guardando…";
  else if(NUBE_DOC&&NUBE_DOC.rev>revVista) t="hay cambios nuevos · se verán al terminar";
  else if(horaGuardado) t="en vivo · guardado "+new Date(horaGuardado).toLocaleTimeString("es-ES",{hour:"2-digit",minute:"2-digit"});
  $("dbtxt").textContent=t; $("dbdot").className=c;
}
window.addEventListener("beforeunload",e=>{ if(sinSubir()){ subir(); e.preventDefault(); e.returnValue="" } });
window.addEventListener("online",()=>{ if(sinSubir()) subir() });
document.addEventListener("visibilitychange",()=>{ if(document.hidden&&tSubir) subir() });

/* ---------- Abrir el tablero ---------- */
function alRecibir(d){
  if(!d){ if(!tableroAbierto()) pantallaVacia(); return }
  let n;
  try{ n=leerDoc(d) }catch(e){ return portada("El plan guardado no se puede leer",`<p>${esc(e.message)}</p>`) }
  if(NUBE_DOC&&n.rev<=NUBE_DOC.rev) return;
  NUBE_DOC=n;
  if(tableroAbierto()) return integrar();
  BASE=n.estado; revVista=n.rev;
  S=normalizar(soloDatos(n.estado)); PLAN_PREVIO=null;
  const movido=abrirEstado(lunesGenerado(S.plan));
  document.body.classList.add("dentro"); $("portada").innerHTML="";
  pintarNube(); limpiarVersiones();
  if(movido) guardarEquipo();
  if(!QUIEN) pedirNombre();
}
function escuchar(){
  portada("Abriendo el tablero…","");
  dejarOir=CR_NUBE.escuchar(alRecibir,e=>{
    if(e.code==="sin-acceso") return expulsar();
    portada("No se puede abrir el tablero",`<p>${esc(e.message)}</p><button class="btn primary" onclick="location.reload()">Reintentar</button>`);
  });
}
function cerrarTablero(){
  cerrarPerfil();
  if(dejarOir){ dejarOir(); dejarOir=null }
  clearTimeout(tSubir); tSubir=null;
  BASE=null; NUBE_DOC=null; revVista=0; fallo=null;
  S=datosEjemplo(); PLAN=planificar({evaluar:true}); render(); cerrar();
  for(const x of ["dTit","dSub","dBody","dFoot","mTit","mSub","mBody","mFoot"]) $(x).textContent="";   // no se dejan datos en la página
  document.body.classList.remove("dentro");
}
function expulsar(){
  subiendo=false; cerrarTablero();
  portada("Esta cuenta no tiene acceso",`<p>Has entrado como <b>${esc(usuario?usuario.correo:"")}</b>, que no está en la lista de personas autorizadas. Pide que añadan tu correo o entra con otra cuenta.</p>
    <button class="btn primary" onclick="location.reload()">Reintentar</button><button class="btn" id="ptSalir">Entrar con otra cuenta</button>`);
  $("ptSalir").onclick=()=>CR_NUBE.salir();
}

/* ---------- Pantallas de entrada ---------- */
document.body.insertAdjacentHTML("beforeend",'<div id="portada"></div>');
function portada(titulo,html){
  document.body.classList.remove("dentro");
  $("portada").innerHTML=`<div class="caja"><img class="logo" src="${$("logo").src}" alt="Nordex"><h1>${titulo}</h1>${html}<p class="err" id="ptErr" role="alert"></p></div>`;
}
const errorPortada=e=>{ const el=$("ptErr"); if(el) el.textContent=e?(e.message||String(e)):"" };
const intentar=fn=>async ev=>{
  if(ev&&ev.preventDefault) ev.preventDefault();
  errorPortada(null);
  try{ await fn() }catch(e){ errorPortada(e) }
};
function pantallaEntrar(){
  portada("Cuadro de Rotaciones",`<p>Entra con una cuenta autorizada para ver el tablero del equipo.</p>
    <button class="btn primary ancho" id="ptGoogle">Entrar con Google</button>
    <div class="o">o con tu correo</div>
    <form id="ptForm"><label>Correo<input type="email" id="ptCorreo" autocomplete="username" required></label>
      <label>Contraseña<input type="password" id="ptClave" autocomplete="current-password" minlength="8" required></label>
      <button class="btn ancho" type="submit">Entrar</button></form>
    <div class="enlaces"><button id="ptCrear">Es mi primera vez: crear la cuenta</button><button id="ptOlvido">He olvidado la contraseña</button></div>`);
  const c=()=>$("ptCorreo").value.trim().toLowerCase(), k=()=>$("ptClave").value;
  $("ptGoogle").onclick=intentar(()=>CR_NUBE.entrarGoogle());
  $("ptForm").onsubmit=intentar(()=>CR_NUBE.entrarCorreo(c(),k()));
  $("ptCrear").onclick=intentar(()=>{ if($("ptForm").reportValidity()) return CR_NUBE.crearCuenta(c(),k()) });
  $("ptOlvido").onclick=intentar(async()=>{
    if(!c()) throw new Error("Escribe antes tu correo.");
    await CR_NUBE.olvidada(c()); errorPortada("Si ese correo tiene cuenta, te llegará un mensaje para cambiar la contraseña.") });
}
function pantallaVerificar(){
  portada("Confirma tu correo",`<p>Hemos enviado un mensaje a <b>${esc(usuario.correo)}</b>. Abre el enlace que lleva y vuelve aquí. Mira también en correo no deseado.</p>
    <button class="btn primary" id="ptYa">Ya lo he confirmado</button><button class="btn" id="ptOtra">Enviar otra vez</button><button class="btn" id="ptSalir">Usar otra cuenta</button>`);
  $("ptYa").onclick=intentar(async()=>{ if(!await CR_NUBE.comprobarCorreo()) throw new Error("Todavía no consta como confirmado.") });
  $("ptOtra").onclick=intentar(async()=>{ await CR_NUBE.reenviar(); errorPortada("Enviado.") });
  $("ptSalir").onclick=()=>CR_NUBE.salir();
}
function pantallaVacia(){
  portada("El tablero está vacío",`<p>Aún no hay ningún plan compartido. Lo que cargues ahora lo verá todo el equipo.</p>
    <button class="btn primary" id="ptEjemplo">Empezar con datos de ejemplo</button>
    <label class="btn">Cargar un plan (.json)<input type="file" id="ptPlan" accept=".json,application/json" hidden></label>`);
  const crear=async e=>{
    const estado=llevarA(soloDatos(e),INICIO);
    await conLimite(CR_NUBE.transaccion(d=>d?null:{doc:{rev:1,json:JSON.stringify(estado),quien:QUIEN||usuario.correo,ultimos:[],version:0}}),20000);
  };
  $("ptEjemplo").onclick=intentar(()=>{ S=datosEjemplo(); PLAN=planificar(); S.plan.asignaciones=asignacionesDe(PLAN); S.plan.generado=PLAN.generado; return crear(S) });
  $("ptPlan").onchange=intentar(async()=>{
    const f=$("ptPlan").files[0]; if(!f) return;
    const x=leerCopia(await f.text()); if(!x.config.inicio&&x._base) x.config.inicio=x._base;
    await crear(x) });
}

/* ---------- Menú ---------- */
$("menuMas").insertAdjacentHTML("beforeend",`<button id="btnUltimos" role="menuitem">Últimos cambios…<em>Quién ha cambiado qué, y cuándo</em></button>
  <button id="btnVersiones" role="menuitem">Versiones anteriores…<em>Ver, descargar o recuperar el plan de cualquier momento de la última semana</em></button>
  <button id="btnSalir" role="menuitem">Cerrar sesión<em id="quienSoy"></em></button>`);
$("btnSalir").onclick=async()=>{ if(sinSubir()) await subir(); if(!sinSubir()||confirm("Hay cambios sin guardar y se perderán. ¿Salir?")) CR_NUBE.salir() };
$("btnUltimos").onclick=()=>{
  const us=[...(NUBE_DOC&&NUBE_DOC.ultimos||[])].reverse();
  abrir("Últimos cambios","Los 60 más recientes",us.length?us.map(u=>`<div class="ultimo"><b>${esc(u.quien)}</b> <span>${fechaHora(u.cuando)}</span>
    <div>${u.que.map(esc).join(", ")}${u.mas?` y ${u.mas} más`:""}</div></div>`).join(""):"<p>Todavía no hay cambios.</p>",
    `<button class="btn" onclick="window.__cerrar()">Cerrar</button>`);
};

/* ---------- Versiones anteriores ---------- */
const fechaVersion=ms=>new Date(ms).toLocaleString("es-ES",{weekday:"short",day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"});
$("btnVersiones").onclick=async()=>{
  const pie=`<button class="btn" onclick="window.__cerrar()">Cerrar</button>`;
  abrir("Versiones anteriores","Las de los últimos 7 días. Se guardan solas, cada 15 minutos como mucho y antes de un cambio grande","<p>Cargando…</p>",pie);
  $("dBody").innerHTML='<div id="vLista"></div><button class="btn sm" id="vMas">Ver más antiguas</button>';
  let ultima=null;
  const mas=async()=>{
    $("vMas").disabled=true; $("vMas").textContent="Cargando…";
    try{
      const todas=await conLimite(CR_NUBE.versiones(ultima),20000), vs=dentroDePlazo(todas), l=$("vLista"); if(!l) return;
      l.insertAdjacentHTML("beforeend",vs.map(v=>`<div class="ultimo version"><div><b>${fechaVersion(v.cuando)}</b><br>Último cambio de ${esc(v.quien)}</div>
        <button class="btn sm" data-vbajar="${v.rev}" data-cuando="${v.cuando}">Descargar</button>
        <button class="btn sm" data-vver="${v.rev}" data-cuando="${v.cuando}">Recuperar…</button></div>`).join(""));
      if(!vs.length&&ultima===null) l.innerHTML="<p>Todavía no hay versiones: la primera se guarda con el próximo cambio.</p>";
      if(vs.length) ultima=vs[vs.length-1].rev;
      $("vMas").disabled=false; $("vMas").textContent="Ver más antiguas"; $("vMas").hidden=todas.length<POR_PAGINA||vs.length<todas.length||vs[vs.length-1].cuando<limiteVersiones();
    }catch(e){ if($("vMas")){ $("vMas").disabled=false; $("vMas").textContent="Reintentar"; aviso("No se han podido cargar las versiones: "+e.message) } }
  };
  $("vMas").onclick=mas; mas();
};
$("dBody").addEventListener("click",async e=>{
  const t=e.target.closest("[data-vver],[data-vbajar]"); if(!t) return;
  const rev=+(t.dataset.vver||t.dataset.vbajar), cuando=+t.dataset.cuando;
  t.disabled=true;
  let v;
  try{ v=soloDatos(normalizar(JSON.parse(await conLimite(CR_NUBE.contenido(rev),20000)))) }
  catch(err){ t.disabled=false; return aviso("No se ha podido abrir esa versión: "+err.message) }
  t.disabled=false;
  if(t.dataset.vbajar){
    const antes=S; let txt;
    try{ S=v; txt=copiaJSON() }finally{ S=antes }
    return descargar("plan-"+fechaISO(new Date(cuando))+"-v"+rev+".json",txt,"application/json");
  }
  const x=llevarA(v,INICIO), que=Fusion.resumen(soloDatos(S),x);
  if(!que.length) return aviso("Esa versión es igual que el plan actual.");
  abrir("Recuperar esta versión",fechaVersion(cuando),`<p>El plan de <b>todo el equipo</b> volverá a como estaba entonces. Cambiará ${que.length===1?"esto":`esto (${que.length})`}:</p>
    <p>${que.slice(0,30).map(esc).join(", ")}${que.length>30?` y ${que.length-30} más`:""}.</p>
    <p>El plan de ahora se guarda antes como otra versión, así que se puede deshacer.</p>`,
    `<button class="btn primary" id="vOk">Recuperar</button><button class="btn" id="vNo">Volver a la lista</button>`);
  $("vNo").onclick=()=>$("btnVersiones").click();
  $("vOk").onclick=()=>{
    S=normalizar(soloDatos(x)); PLAN_PREVIO=null; if(SEL&&!proy(SEL)) SEL=null;
    cerrar(); PLAN=planificar({evaluar:true}); render(); $("demoBanner").style.display=esEjemplo()?"":"none";
    forzarVersion=true; guardarEquipo();
    aviso("Plan recuperado: "+fechaVersion(cuando)+".");
  };
});

/* ---------- Arranque ---------- */
function arrancarEquipo(){
  portada("Cargando…","");
  let ultimo;
  CR_NUBE.sesion(u=>{
    const clave=u?u.correo+"|"+u.verificado:"";
    if(clave===ultimo) return;
    ultimo=clave;
    if(tableroAbierto()||dejarOir){ cerrarTablero(); if(!u) return location.reload() }
    usuario=u;
    $("quienSoy").textContent=u?u.correo:"";
    if(!u) return pantallaEntrar();
    /* el nombre va con la cuenta: el que se puso a mano solo vale para quien lo puso */
    QUIEN=null; try{ if(localStorage.getItem("cr-quien-de")===u.correo) QUIEN=localStorage.getItem("cr-quien") }catch(e){}
    QUIEN=QUIEN||u.nombre||null;
    if(!u.verificado) return pantallaVerificar();
    escuchar();
  });
}
if(window.CR_NUBE) arrancarEquipo();
else{ portada("Cargando…",""); window.addEventListener("cr-nube",arrancarEquipo,{once:true});
  window.addEventListener("cr-nube-error",e=>portada("No se puede conectar",`<p>${esc(e.detail)}</p><button class="btn primary" onclick="location.reload()">Reintentar</button>`),{once:true}) }
