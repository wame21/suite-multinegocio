// Guion del reel: el único lugar con textos y tiempos (segundos). Script clásico y no módulo: reel.html se abre
// con file://, donde Chromium bloquea los módulos. check.mjs lee lo mismo desde la página.
// Reglas (las revisa check.mjs): 7 palabras o menos por texto, visible 1.5 s o más, dentro de la zona segura.
window.ESCENAS = [
  { id: "gancho", desde: 0, hasta: 3.5, textos: [
    { texto: "¿Tus meseros no se dan abasto?", desde: 0, hasta: 1.75 },
    { texto: "¿Y las comandas llegan mal?", desde: 1.75, hasta: 3.5 },
  ] },
  { id: "qr", desde: 3.5, hasta: 6.5, textos: [
    { texto: "Que tu cliente pida desde la mesa", desde: 3.5, hasta: 6.5 },
  ] },
  { id: "menu", desde: 6.5, hasta: 13.5, textos: [
    { texto: "Menú con fotos, con tu marca", desde: 6.5, hasta: 9.6 },
    { texto: "Elige, personaliza y envía", desde: 9.6, hasta: 13.5 },
  ] },
  { id: "seguimiento", desde: 13.5, hasta: 16.5, textos: [
    { texto: "Sigue su pedido en vivo", desde: 13.5, hasta: 16.5 },
  ] },
  { id: "cocina", desde: 16.5, hasta: 21.5, textos: [
    { texto: "Llega a caja y cocina al instante", desde: 16.5, hasta: 19 },
    { texto: "Sin reescribir. Sin errores.", desde: 19, hasta: 21.5 },
  ] },
  { id: "mesero", desde: 21.5, hasta: 25.5, textos: [
    { texto: "Tus meseros atienden, no toman órdenes", desde: 21.5, hasta: 25.5 },
  ] },
  { id: "carta", desde: 25.5, hasta: 28.5, textos: [
    { texto: "Tu menú también en redes y Maps", desde: 25.5, hasta: 28.5 },
  ] },
  { id: "erp", desde: 28.5, hasta: 31.5, textos: [
    { texto: "Y además: caja, finanzas y reportes", desde: 28.5, hasta: 31.5 },
  ] },
  { id: "cta", desde: 31.5, hasta: 36.5, marca: "Suite de negocios", textos: [
    { texto: "Pide tu demo gratis", desde: 31.5, hasta: 36.5 },
    { texto: "Escríbenos DEMO por mensaje", desde: 32, hasta: 36.5 },
  ] },
];
