// Radar de clientes de URCA · entrar y salir
//
//   POST /api/entrar   {"clave": "…"}   → deja la cookie de sesión (30 días)
//   GET  /api/entrar?salir=1             → cierra la sesión
//   GET  /api/entrar                     → {"dentro": true|false}
//
// Como mucho 10 intentos fallidos por hora y dirección IP (contador en Upstash Redis,
// el mismo del cupo de Google). Si el contador no responde, cada fallo espera un poco más.

const { claveCorrecta, crearCookie, borrarCookie, configurado, autorizado } = require("./_acceso");

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
const MAX_FALLOS_HORA = 10;

async function redis(...orden) {
  if (!REDIS_URL || !REDIS_TOKEN) throw new Error("sin contador");
  const r = await fetch(REDIS_URL, { method: "POST", signal: AbortSignal.timeout(4000),
    headers: { Authorization: "Bearer " + REDIS_TOKEN, "Content-Type": "application/json" }, body: JSON.stringify(orden) });
  const d = await r.json();
  if (!r.ok || d.error) throw new Error("contador");
  return d.result;
}

function ip(req) {
  return String(req.headers["x-forwarded-for"] || req.socket && req.socket.remoteAddress || "?").split(",")[0].trim();
}

function leerCuerpo(req) {
  return new Promise(ok => {
    if (req.body !== undefined) return ok(typeof req.body === "string" ? req.body : JSON.stringify(req.body));
    let t = "";
    req.on("data", c => { t += c; if (t.length > 2000) req.destroy(); });
    req.on("end", () => ok(t));
    req.on("error", () => ok(""));
  });
}

const espera = ms => new Promise(ok => setTimeout(ok, ms));

module.exports = async function handler(req, res) {
  const responder = (codigo, datos, cookie) => {
    res.statusCode = codigo;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    if (cookie) res.setHeader("Set-Cookie", cookie);
    res.end(JSON.stringify(datos));
  };
  const q = new URL(req.url, "http://x").searchParams;

  if (req.method === "GET") {
    if (q.get("salir")) return responder(200, { ok: true, dentro: false }, borrarCookie());
    return responder(200, { ok: true, dentro: autorizado(req), configurado: configurado() });
  }
  if (req.method !== "POST") return responder(405, { ok: false, error: "Método no permitido." });
  if (!configurado()) return responder(503, { ok: false, error: "El radar está cerrado: falta configurar la contraseña (RADAR_CLAVE en Vercel)." });

  const clave = `radar:entrar:${ip(req)}:${new Date().toISOString().slice(0, 13)}`;
  let fallos = 0;
  try { fallos = Number(await redis("GET", clave)) || 0; } catch (_) {}
  if (fallos >= MAX_FALLOS_HORA) return responder(429, { ok: false, error: "Demasiados intentos. Espera una hora y vuelve a probar." });

  let intento = "";
  try { intento = String(JSON.parse(await leerCuerpo(req) || "{}").clave || ""); } catch (_) {}
  if (claveCorrecta(intento)) return responder(200, { ok: true, dentro: true }, crearCookie());

  try { const n = await redis("INCR", clave); if (Number(n) === 1) await redis("EXPIRE", clave, 3600); } catch (_) {}
  await espera(700 + Math.min(fallos, 10) * 150);
  responder(401, { ok: false, error: "Contraseña incorrecta." });
};
