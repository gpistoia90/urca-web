// Radar de clientes de URCA · acceso con contraseña (módulo compartido, no es una ruta:
// en Vercel los archivos de /api que empiezan por «_» no se publican como función).
//
// La contraseña vive solo en Vercel, en la variable RADAR_CLAVE (tipo Secret). Al entrar,
// /api/entrar deja una cookie firmada con esa contraseña que dura 30 días. Cambiar la
// contraseña en Vercel (y redesplegar) cierra todas las sesiones abiertas.
// Sin RADAR_CLAVE el radar queda cerrado (falla cerrado).

const crypto = require("crypto");

const COOKIE = "radar_sesion";
const DIAS = 30;

const clave = () => process.env.RADAR_CLAVE || "";
const configurado = () => clave().length > 0;

function firma(texto) {
  return crypto.createHmac("sha256", "radar-urca:" + clave()).update(texto).digest("base64url");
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

function crearCookie() {
  const caduca = String(Date.now() + DIAS * 864e5);
  return `${COOKIE}=${caduca}.${firma(caduca)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DIAS * 86400}`;
}

function borrarCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function autorizado(req) {
  if (!configurado()) return false;
  const m = (req.headers.cookie || "").match(new RegExp("(?:^|;\\s*)" + COOKIE + "=([^;]+)"));
  if (!m) return false;
  const [caduca, f] = m[1].split(".");
  if (!caduca || !f || !(Number(caduca) > Date.now())) return false;
  return iguales(f, firma(caduca));
}

// Respuesta común cuando falta la contraseña.
function sinAcceso(res) {
  res.statusCode = 401;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  res.end(JSON.stringify({ ok: false, acceso: true,
    error: configurado() ? "Hace falta la contraseña del radar." : "El radar está cerrado: falta configurar la contraseña (RADAR_CLAVE en Vercel)." }));
}

module.exports = { autorizado, claveCorrecta, crearCookie, borrarCookie, configurado, sinAcceso };
