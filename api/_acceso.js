// Radar de clientes de URCA · acceso con contraseña (módulo compartido, no es una ruta:
// en Vercel los archivos de /api que empiezan por «_» no se publican como función).
//
// La contraseña vive solo en Vercel, en la variable RADAR_CLAVE (tipo Secret). Al entrar,
// /api/entrar deja una cookie firmada con esa contraseña que dura 30 días. Cambiar la
// contraseña en Vercel (y redesplegar) cierra todas las sesiones abiertas.
// Sin RADAR_CLAVE el radar queda cerrado (falla cerrado).
//
// Dos niveles (17/12/2026):
//   admin  → RADAR_CLAVE: radar, protocolo y todo lo interno (Gonza).
//   equipo → PROTOCOLO_CLAVE: solo el protocolo web por cliente (Gonza Fortes y quien lleve cuentas).
// El nivel va dentro de la cookie firmada; las cookies antiguas (sin nivel) cuentan como admin.

const crypto = require("crypto");

const COOKIE = "radar_sesion";
const DIAS = 30;

const clave = () => process.env.RADAR_CLAVE || "";
const claveEquipo = () => process.env.PROTOCOLO_CLAVE || "";
const configurado = () => clave().length > 0;
const NIVELES = ["admin", "equipo"];

// Las sesiones de equipo se firman también con PROTOCOLO_CLAVE: si se cambia, se cierran al momento.
function firma(texto, n) {
  const secreto = "radar-urca:" + clave() + (n === "equipo" ? ":equipo:" + claveEquipo() : "");
  return crypto.createHmac("sha256", secreto).update(texto).digest("base64url");
}

function iguales(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function claveCorrecta(intento) {
  if (!configurado()) return false;
  const h = s => crypto.createHash("sha256").update(String(s)).digest("hex");
  return iguales(h(intento), h(clave()));
}

// Devuelve el nivel que abre esa contraseña: "admin", "equipo" o null.
function nivelDeClave(intento) {
  if (!configurado() || !intento) return null;
  const h = s => crypto.createHash("sha256").update(String(s)).digest("hex");
  if (iguales(h(intento), h(clave()))) return "admin";
  if (claveEquipo() && iguales(h(intento), h(claveEquipo()))) return "equipo";
  return null;
}

function crearCookie(nivel) {
  const n = NIVELES.includes(nivel) ? nivel : "admin";
  const caduca = String(Date.now() + DIAS * 864e5);
  return `${COOKIE}=${caduca}.${n}.${firma(caduca + "." + n, n)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DIAS * 86400}`;
}

function borrarCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

// Nivel de la sesión que trae la petición, o null si no hay sesión válida.
function nivel(req) {
  if (!configurado()) return null;
  const m = (req.headers.cookie || "").match(new RegExp("(?:^|;\\s*)" + COOKIE + "=([^;]+)"));
  if (!m) return null;
  const partes = m[1].split(".");
  const caduca = partes[0];
  if (!caduca || !(Number(caduca) > Date.now())) return null;
  if (partes.length === 2) return iguales(partes[1], firma(caduca)) ? "admin" : null; // cookie antigua
  if (partes.length === 3 && NIVELES.includes(partes[1]) && !(partes[1] === "equipo" && !claveEquipo()) && iguales(partes[2], firma(caduca + "." + partes[1], partes[1]))) return partes[1];
  return null;
}

// Por defecto solo admin (radar). Con "equipo" vale admin o equipo (protocolo).
function autorizado(req, minimo) {
  const n = nivel(req);
  if (!n) return false;
  return minimo === "equipo" ? true : n === "admin";
}

// Respuesta común cuando falta la contraseña.
function sinAcceso(res, texto) {
  res.statusCode = 401;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  res.end(JSON.stringify({ ok: false, acceso: true,
    error: configurado() ? (texto || "Hace falta la contraseña del radar.") : "El radar está cerrado: falta configurar la contraseña (RADAR_CLAVE en Vercel)." }));
}

module.exports = { autorizado, nivel, nivelDeClave, claveCorrecta, crearCookie, borrarCookie, configurado, sinAcceso };
