// Protocolo web por cliente · guarda los checks de cada paso (herramienta interna de URCA)
//
//   GET  /api/protocolo                    → {clientes: [{slug, nombre, creado, hechos}]}
//   GET  /api/protocolo?cliente=<slug>     → {cliente: {...}, pasos: {p1: {hecho, quien, fecha, nota}, ...}}
//   POST /api/protocolo {accion: "crear", nombre}                       → crea el cliente
//   POST /api/protocolo {accion: "paso", cliente, paso, hecho, quien, nota} → guarda un paso
//   POST /api/protocolo {accion: "archivar", cliente, archivado}         → lo oculta o lo recupera
//
// Acceso (api/_acceso.js): la contraseña de admin (RADAR_CLAVE) o la de equipo (PROTOCOLO_CLAVE).
// La de equipo solo abre esto, no el radar.
// Los datos viven en el mismo Upstash Redis que el radar:
//   protocolo:clientes      hash  slug → {"nombre", "creado", "archivado"}
//   protocolo:c:<slug>      hash  p1…p21 → {"hecho", "quien", "fecha", "nota"}

const { autorizado, sinAcceso } = require("./_acceso");

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
const CLIENTES = "protocolo:clientes";
const PASOS = /^p([1-9]|1[0-9]|2[01])$/;
const MAX_CLIENTES = 300;

async function redis(...orden) {
  if (!REDIS_URL || !REDIS_TOKEN) throw new Error("Falta el almacén de datos (Upstash) en Vercel.");
  const r = await fetch(REDIS_URL, { method: "POST", signal: AbortSignal.timeout(5000),
    headers: { Authorization: "Bearer " + REDIS_TOKEN, "Content-Type": "application/json" }, body: JSON.stringify(orden) });
  const d = await r.json();
  if (!r.ok || d.error) throw new Error("El almacén de datos no responde.");
  return d.result;
}

// HGETALL devuelve [campo, valor, campo, valor…]
function aObjeto(lista) {
  const o = {};
  for (let i = 0; i + 1 < (lista || []).length; i += 2) {
    try { o[lista[i]] = JSON.parse(lista[i + 1]); } catch (_) {}
  }
  return o;
}

function slugDe(nombre) {
  return String(nombre).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

const texto = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

function leerCuerpo(req) {
  return new Promise(ok => {
    if (req.body !== undefined) return ok(typeof req.body === "string" ? req.body : JSON.stringify(req.body));
    let t = "";
    req.on("data", c => { t += c; if (t.length > 4000) req.destroy(); });
    req.on("end", () => ok(t));
    req.on("error", () => ok(""));
  });
}

module.exports = async function handler(req, res) {
  const responder = (codigo, datos) => {
    res.statusCode = codigo;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    res.end(JSON.stringify(datos));
  };
  if (!autorizado(req, "equipo")) return sinAcceso(res, "Hace falta la contraseña del equipo.");

  try {
    if (req.method === "GET") {
      const q = new URL(req.url, "http://x").searchParams;
      const slug = q.get("cliente");
      if (slug) {
        if (!/^[a-z0-9-]{1,60}$/.test(slug)) return responder(400, { ok: false, error: "Cliente no válido." });
        const cliente = await redis("HGET", CLIENTES, slug);
        if (!cliente) return responder(404, { ok: false, error: "Ese cliente no existe." });
        const pasos = aObjeto(await redis("HGETALL", "protocolo:c:" + slug));
        return responder(200, { ok: true, cliente: Object.assign({ slug }, JSON.parse(cliente)), pasos });
      }
      const todos = aObjeto(await redis("HGETALL", CLIENTES));
      const clientes = [];
      for (const [s, c] of Object.entries(todos)) {
        const pasos = aObjeto(await redis("HGETALL", "protocolo:c:" + s));
        clientes.push(Object.assign({ slug: s, hechos: Object.values(pasos).filter(p => p && p.hecho).length }, c));
      }
      clientes.sort((a, b) => String(b.creado).localeCompare(String(a.creado)));
      return responder(200, { ok: true, clientes });
    }

    if (req.method !== "POST") return responder(405, { ok: false, error: "Método no permitido." });
    let cuerpo = {};
    try { cuerpo = JSON.parse(await leerCuerpo(req) || "{}"); } catch (_) { return responder(400, { ok: false, error: "Datos no válidos." }); }

    if (cuerpo.accion === "crear") {
      const nombre = texto(cuerpo.nombre, 80);
      const slug = slugDe(nombre);
      if (!slug) return responder(400, { ok: false, error: "Escribe el nombre del cliente." });
      if (await redis("HEXISTS", CLIENTES, slug)) return responder(409, { ok: false, error: "Ya hay un cliente con ese nombre.", slug });
      if (Number(await redis("HLEN", CLIENTES)) >= MAX_CLIENTES) return responder(400, { ok: false, error: "Hay demasiados clientes guardados." });
      const datos = { nombre, creado: new Date().toISOString(), archivado: false, quien: texto(cuerpo.quien, 40) };
      await redis("HSET", CLIENTES, slug, JSON.stringify(datos));
      return responder(200, { ok: true, cliente: Object.assign({ slug }, datos) });
    }

    const slug = texto(cuerpo.cliente, 60);
    if (!/^[a-z0-9-]{1,60}$/.test(slug)) return responder(400, { ok: false, error: "Cliente no válido." });
    const actual = await redis("HGET", CLIENTES, slug);
    if (!actual) return responder(404, { ok: false, error: "Ese cliente no existe." });

    if (cuerpo.accion === "paso") {
      const paso = texto(cuerpo.paso, 4);
      if (!PASOS.test(paso)) return responder(400, { ok: false, error: "Paso no válido." });
      const datos = { hecho: !!cuerpo.hecho, quien: texto(cuerpo.quien, 40), fecha: new Date().toISOString(), nota: texto(cuerpo.nota, 600) };
      await redis("HSET", "protocolo:c:" + slug, paso, JSON.stringify(datos));
      return responder(200, { ok: true, paso, datos });
    }

    if (cuerpo.accion === "archivar") {
      const datos = Object.assign(JSON.parse(actual), { archivado: !!cuerpo.archivado });
      await redis("HSET", CLIENTES, slug, JSON.stringify(datos));
      return responder(200, { ok: true, cliente: Object.assign({ slug }, datos) });
    }

    return responder(400, { ok: false, error: "Acción no válida." });
  } catch (e) {
    return responder(503, { ok: false, error: e.message || "No se pudo guardar. Prueba otra vez." });
  }
};
