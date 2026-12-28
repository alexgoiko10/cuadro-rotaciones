/* Conexión real: Firebase Authentication y Cloud Firestore.
   CONFIG identifica el proyecto (consola → Configuración del proyecto → Tus apps). No es secreta:
   quien protege los datos son las reglas de firestore.rules. */
const CONFIG={
  apiKey:"AIzaSyAp8BP6wWWnPysr31-J7WXULJgH5oeVp4k",
  authDomain:"planningsvspain.firebaseapp.com",
  projectId:"planningsvspain",
  storageBucket:"planningsvspain.firebasestorage.app",
  messagingSenderId:"488468315435",
  appId:"1:488468315435:web:980b0b0aae12c76b37196e"};
const V="https://www.gstatic.com/firebasejs/13.5.1/";
const TEXTOS={
  "auth/invalid-credential":"El correo o la contraseña no son correctos.",
  "auth/email-already-in-use":"Ese correo ya tiene cuenta: pulsa «Entrar».",
  "auth/weak-password":"La contraseña es demasiado corta.",
  "auth/too-many-requests":"Demasiados intentos. Espera unos minutos.",
  "auth/network-request-failed":"No hay conexión.",
  "auth/popup-blocked":"El navegador ha bloqueado la ventana de Google. Permítela y vuelve a probar.",
  "auth/popup-closed-by-user":"Se ha cerrado la ventana antes de terminar.",
  "auth/operation-not-allowed":"Esta forma de entrar no está activada en Firebase.",
  "auth/configuration-not-found":"Falta activar Authentication en la consola de Firebase.",
  "auth/unauthorized-domain":"Esta dirección no está en los dominios autorizados de Firebase Authentication."};
const traducir=e=>{
  const c=e&&e.code||"";
  if(c==="vacio") return e;
  const code=c==="permission-denied"?"sin-acceso":c==="unavailable"?"sin-red":c;
  return Object.assign(new Error(TEXTOS[c]||(code==="sin-red"?"No hay conexión.":e&&e.message||String(e))),{code});
};
const con=fn=>async(...a)=>{ try{ return await fn(...a) }catch(e){ throw traducir(e) } };
try{
  const [{initializeApp},A,F]=await Promise.all([import(V+"firebase-app.js"),import(V+"firebase-auth.js"),import(V+"firebase-firestore.js")]);
  const app=initializeApp(CONFIG), auth=A.getAuth(app), fs=F.getFirestore(app);
  auth.languageCode="es";
  const ref=F.doc(fs,"tableros","principal");
  const persona=u=>u&&{correo:(u.email||"").toLowerCase(),nombre:u.displayName||"",verificado:u.emailVerified};
  let avisar=()=>{};
  window.CR_NUBE={
    sesion(cb){ avisar=cb; A.onAuthStateChanged(auth,u=>cb(persona(u))) },
    entrarGoogle:con(()=>{ const p=new A.GoogleAuthProvider(); p.setCustomParameters({prompt:"select_account"}); return A.signInWithPopup(auth,p) }),
    entrarCorreo:con((c,k)=>A.signInWithEmailAndPassword(auth,c,k)),
    crearCuenta:con(async(c,k)=>{ const x=await A.createUserWithEmailAndPassword(auth,c,k); await A.sendEmailVerification(x.user) }),
    olvidada:con(c=>A.sendPasswordResetEmail(auth,c)),
    reenviar:con(()=>A.sendEmailVerification(auth.currentUser)),
    comprobarCorreo:con(async()=>{ const u=auth.currentUser; await u.reload(); if(!u.emailVerified) return false;
      await u.getIdToken(true); avisar(persona(u)); return true }),   // el permiso nuevo va en el token
    salir:()=>A.signOut(auth),
    escuchar:(cb,mal)=>F.onSnapshot(ref,d=>{
      if(d.metadata.hasPendingWrites||(!d.exists()&&d.metadata.fromCache)) return;
      cb(d.exists()?d.data():null) },e=>mal(traducir(e))),
    transaccion:con(fn=>F.runTransaction(fs,async t=>{
      const d=await t.get(ref), a=d.exists()?d.data():null, n=fn(a);
      if(!n) return;
      if(n.guardarAnterior){       // la ficha y el contenido van aparte: la lista se carga sin bajar todos los planes
        t.set(F.doc(ref,"versiones",String(a.rev)),{rev:a.rev,quien:a.quien,correo:a.correo,cuando:a.cuando});
        t.set(F.doc(ref,"contenidos",String(a.rev)),{json:a.json});
      }
      t.set(ref,{...n.doc,correo:auth.currentUser.email,cuando:F.serverTimestamp()});
    })),
    versiones:con(async antes=>(await F.getDocs(F.query(F.collection(ref,"versiones"),F.orderBy("rev","desc"),...(antes==null?[]:[F.startAfter(antes)]),F.limit(50))))
      .docs.map(d=>{ const v=d.data(); return {...v,cuando:v.cuando.toMillis()} })),
    /* borra las anteriores a esa fecha menos la más reciente de ellas, en tandas (límite de las reglas) */
    purgar:con(async limite=>{
      const viejas=(await F.getDocs(F.query(F.collection(ref,"versiones"),F.where("cuando","<",F.Timestamp.fromMillis(limite)),F.orderBy("cuando","desc"),F.limit(200)))).docs.slice(1);
      for(let i=0;i<viejas.length;i+=8){
        const b=F.writeBatch(fs);
        viejas.slice(i,i+8).forEach(d=>{ b.delete(F.doc(ref,"contenidos",d.id)); b.delete(d.ref) });
        await b.commit();
      } }),
    contenido:con(async rev=>{ const d=await F.getDoc(F.doc(ref,"contenidos",String(rev)));
      if(!d.exists()) throw new Error("Esa versión ya no existe."); return d.data().json }),
  };
  window.dispatchEvent(new Event("cr-nube"));
}catch(e){ window.dispatchEvent(new CustomEvent("cr-nube-error",{detail:e.message||String(e)})) }
