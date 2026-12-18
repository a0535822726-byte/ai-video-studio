const API_BASE = "https://api.dev.runwayml.com/v1";
const VERSION = "2024-11-06";

function send(res, status, data) {
  res.status(status).setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}

function validTaskId(value) {
  return typeof value === "string" && /^[0-9a-f-]{20,40}$/i.test(value);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "الطريقة غير مدعومة." });

  const secret = process.env.RUNWAYML_API_SECRET;
  const accessCode = process.env.STUDIO_ACCESS_CODE;
  if (!secret || !accessCode) {
    return send(res, 503, {
      error: "التوليد غير مهيأ بعد. يحتاج صاحب الاستضافة إلى إضافة RUNWAYML_API_SECRET و STUDIO_ACCESS_CODE في إعدادات الأسرار."
    });
  }

  const suppliedCode = req.headers["x-studio-access-code"];
  if (typeof suppliedCode !== "string" || suppliedCode !== accessCode) {
    return send(res, 401, { error: "رمز تشغيل الاستوديو غير صحيح." });
  }

  const body = req.body || {};
  const action = body.action;
  if (action === "image" || action === "video") {
    const ip = (req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").toString().split(",")[0].trim();
    const now = Date.now();
    const limits = globalThis.__studioGenerationLimits || (globalThis.__studioGenerationLimits = new Map());
    const recent = (limits.get(ip) || []).filter((time) => now - time < 60 * 60 * 1000);
    if (recent.length >= 5) return send(res, 429, { error: "وصلت إلى الحد التجريبي: 5 طلبات توليد في الساعة. حاول لاحقاً." });
    recent.push(now);
    limits.set(ip, recent);
  }
  let endpoint = "";
  let payload = null;

  if (action === "image") {
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt || prompt.length > 1000) {
      return send(res, 400, { error: "اكتب وصفاً للصورة من 1 إلى 1000 حرف." });
    }
    const ratio = body.ratio === "9:16" ? "1024:1792" : body.ratio === "1:1" ? "1024:1024" : "1920:1080";
    endpoint = "/text_to_image";
    payload = { model: "gen4_image_turbo", promptText: prompt, ratio };
  } else if (action === "video") {
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    const imageUrl = typeof body.imageUrl === "string" ? body.imageUrl : "";
    if (!prompt || prompt.length > 1000) {
      return send(res, 400, { error: "اكتب وصف حركة من 1 إلى 1000 حرف." });
    }
    if (!/^https:\/\//i.test(imageUrl) || imageUrl.length > 2048) {
      return send(res, 400, { error: "الصورة المرجعية غير صالحة." });
    }
    endpoint = "/image_to_video";
    payload = {
      model: "seedance2_5_flash",
      promptImage: imageUrl,
      promptText: prompt,
      ratio: body.ratio === "9:16" ? "720:1280" : "1280:720",
      duration: 5
    };
  } else if (action === "status") {
    if (!validTaskId(body.taskId)) return send(res, 400, { error: "معرّف المهمة غير صالح." });
    endpoint = "/tasks/" + body.taskId;
  } else {
    return send(res, 400, { error: "العملية المطلوبة غير معروفة." });
  }

  try {
    const upstream = await fetch(API_BASE + endpoint, {
      method: action === "status" ? "GET" : "POST",
      headers: {
        Authorization: "Bearer " + secret,
        "X-Runway-Version": VERSION,
        ...(payload ? { "Content-Type": "application/json" } : {})
      },
      ...(payload ? { body: JSON.stringify(payload) } : {})
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return send(res, upstream.status, {
        error: data.error || data.message || "تعذر تنفيذ طلب التوليد.",
        details: data.issues || undefined
      });
    }
    return send(res, 200, data);
  } catch (error) {
    return send(res, 502, { error: "تعذر الاتصال بخدمة التوليد حالياً." });
  }
}
