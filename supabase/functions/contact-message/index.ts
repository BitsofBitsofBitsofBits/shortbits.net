const allowedOrigins = new Set([
  "https://www.shortbits.net",
  "https://shortbits.net",
]);
const maxLinks = 3;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": allowedOrigins.has(origin)
      ? origin
      : "https://www.shortbits.net",
    "Access-Control-Allow-Headers": "apikey, authorization, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function jsonResponse(request: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(request),
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function getServiceKey(): string | null {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) {
    return legacy;
  }
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    return typeof keys.default === "string" ? keys.default : null;
  } catch {
    return null;
  }
}

function getServiceConnection() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = getServiceKey();
  if (!url || !key) {
    throw new Error("Supabase service credentials are unavailable.");
  }
  // New-style sb_secret_ keys are not JWTs and must only be sent as the apikey header.
  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json" };
  if (!key.startsWith("sb_")) {
    headers.Authorization = `Bearer ${key}`;
  }
  return {
    restUrl: `${url.replace(/\/$/, "")}/rest/v1`,
    headers,
  };
}

function getClientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip")
    ?? request.headers.get("x-real-ip")
    ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    ?? "unknown";
}

async function dailyHash(value: string, day: string): Promise<string> {
  const secret = getServiceKey();
  if (!secret) throw new Error("Missing hash key.");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key,
    new TextEncoder().encode(JSON.stringify(["contact-v1", day, value])));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type VerificationResult = { ok: true } | { ok: false; status: 403 | 503; error: string };

async function verifyTurnstile(token: string, ip: string): Promise<VerificationResult> {
  const secret = Deno.env.get("TURNSTILE_SECRET_KEY")?.trim();
  const hostnames = (Deno.env.get("TURNSTILE_EXPECTED_HOSTNAMES") ?? "").split(",").map((host) => host.trim());
  const action = Deno.env.get("TURNSTILE_EXPECTED_ACTION");
  if (!secret || /^[123]x0+[A-Z]{2}$/.test(secret) || action !== "contact"
    || !hostnames.length || hostnames.some((host) => !allowedOrigins.has(`https://${host}`))) {
    console.error("Contact Siteverify configuration unavailable.");
    return { ok: false, status: 503, error: "Verification service is unavailable. Please try again shortly. (siteverify-unavailable)" };
  }
  if (!token) {
    console.error("Contact Siteverify rejected: missing-input-response (no token submitted).");
    return { ok: false, status: 403, error: "Verification token is missing. Refresh the page and try again. (missing-input-response)" };
  }
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  if (ip !== "unknown") {
    form.append("remoteip", ip);
  }
  try {
    const response = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body: form, signal: AbortSignal.timeout(8_000) },
    );
    if (!response.ok) {
      console.error(`Contact Siteverify request failed: HTTP ${response.status}.`);
      return { ok: false, status: 503, error: "Verification service is unavailable. Please try again shortly. (siteverify-unavailable)" };
    }
    const result = await response.json();
    if (result?.success === true && hostnames.includes(result.hostname) && result.action === action) {
      console.info("Contact Siteverify accepted.");
      return { ok: true };
    }
    if (result?.success === true) {
      console.error("Contact Siteverify rejected: site-context-mismatch.");
      return { ok: false, status: 403, error: "Verification failed. Refresh the page and try again. (site-context-mismatch)" };
    }
    const knownCodes = new Set([
      "missing-input-secret", "invalid-input-secret", "missing-input-response",
      "invalid-input-response", "bad-request", "timeout-or-duplicate", "internal-error",
    ]);
    // Only log known diagnostic codes, never the secret, token, IP, or response body.
    const codes = Array.isArray(result?.["error-codes"])
      ? result["error-codes"].filter((code: unknown) => typeof code === "string" && knownCodes.has(code))
      : [];
    const diagnostic = codes.length ? [...new Set(codes)].join(", ") : "unknown-error";
    console.error(`Contact Siteverify rejected: ${diagnostic}.`);
    if (codes.includes("missing-input-secret") || codes.includes("invalid-input-secret")) {
      return { ok: false, status: 503, error: `Verification service is misconfigured. Please contact the site owner. (${diagnostic})` };
    }
    if (codes.includes("internal-error")) {
      return { ok: false, status: 503, error: `Verification service is unavailable. Please try again shortly. (${diagnostic})` };
    }
    return { ok: false, status: 403, error: `Verification failed. Please complete a fresh check and try again. (${diagnostic})` };
  } catch (error) {
    console.error("Contact Siteverify request failed:", error instanceof Error ? error.name : "UnknownError");
    return { ok: false, status: 503, error: "Verification service is unavailable. Please try again shortly. (siteverify-unavailable)" };
  }
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

type EmailStatus = "accepted" | "failed" | "not_configured" | "not_requested";

async function sendContactEmails(name: string, email: string, message: string) {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("CONTACT_EMAIL_FROM");
  const to = Deno.env.get("CONTACT_EMAIL_TO");
  if (!apiKey || !from || !to) {
    console.error("Contact email is not configured: RESEND_API_KEY, CONTACT_EMAIL_FROM, and CONTACT_EMAIL_TO are required.");
    return {
      notification: "not_configured",
      confirmation: email ? "not_configured" : "not_requested",
    };
  }

  async function send(kind: string, payload: Record<string, unknown>): Promise<EmailStatus> {
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, ...payload }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) {
        console.error(`Contact ${kind} email rejected by Resend: HTTP ${response.status}.`);
        return "failed";
      }
      const result = await response.json();
      if (typeof result?.id !== "string" || !result.id) {
        console.error(`Contact ${kind} email response did not include a Resend message ID.`);
        return "failed";
      }
      console.info(`Contact ${kind} email accepted by Resend: ${result.id}`);
      return "accepted";
    } catch (error) {
      console.error(`Contact ${kind} email request failed:`, error instanceof Error ? error.name : "UnknownError");
      return "failed";
    }
  }

  const [notification, confirmation] = await Promise.all([
    send("notification", {
      to: [to],
      ...(email ? { reply_to: email } : {}),
      subject: "New shortbits.net contact message",
      text: `Name: ${name}\nEmail: ${email || "Not provided"}\n\n${message}`,
    }),
    // Do not forward visitor-controlled content to an unverified recipient.
    email ? send("confirmation", {
      to: [email],
      reply_to: to,
      subject: "Your message to shortbits.net was received",
      text: "Thanks for getting in touch! Your message has been saved and is available for Caleb to review.\n\nIf you need to follow up, reply to this email.\n\nIf you did not submit a message at shortbits.net, you can ignore this email.",
    }) : Promise.resolve<EmailStatus>("not_requested"),
  ]);
  return { notification, confirmation };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method !== "POST") {
    return jsonResponse(request, { error: "Method not allowed." }, 405);
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(request, { error: "Invalid request." }, 400);
  }

  const name = readString(body.name);
  const email = readString(body.email);
  const message = readString(body.message);
  const website = readString(body.website);
  const turnstileToken = readString(body.turnstileToken);

  // Bots that fill the hidden field get a normal-looking success and nothing is stored.
  if (website) {
    return jsonResponse(request, { ok: true });
  }
  if (!name || name.length > 100 || !message || message.length > 2000) {
    return jsonResponse(request, { error: "Name and a message of up to 2000 characters are required." }, 400);
  }
  if (email && (email.length > 320 || !emailPattern.test(email))) {
    return jsonResponse(request, { error: "That email address does not look valid." }, 400);
  }
  if ((message.match(/https?:\/\/|www\./gi) ?? []).length > maxLinks) {
    return jsonResponse(request, { error: `Messages can include at most ${maxLinks} links.` }, 400);
  }
  if (turnstileToken.length > 2048) {
    return jsonResponse(request, { error: "Invalid verification token." }, 400);
  }

  const ip = getClientIp(request);
  try {
    const verification = await verifyTurnstile(turnstileToken, ip);
    if (!verification.ok) {
      return jsonResponse(request, { error: verification.error }, verification.status);
    }

    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const yesterday = new Date(now - 24 * 60 * 60_000).toISOString().slice(0, 10);
    const submission = JSON.stringify([ip, name, email, message]);
    const [visitorHash, previousVisitorHash, submissionHash, previousSubmissionHash] = await Promise.all([
      dailyHash(JSON.stringify(["visitor", ip]), today),
      dailyHash(JSON.stringify(["visitor", ip]), yesterday),
      dailyHash(JSON.stringify(["submission", submission]), today),
      dailyHash(JSON.stringify(["submission", submission]), yesterday),
    ]);
    const tokenDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(turnstileToken));
    const tokenHash = Array.from(new Uint8Array(tokenDigest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const { restUrl, headers } = getServiceConnection();
    // Quotas, replay detection, attempt recording and storage share one DB transaction.
    const insert = await fetch(`${restUrl}/rpc/submit_contact_message`, {
      method: "POST",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({
        p_visitor_hash: visitorHash, p_previous_visitor_hash: previousVisitorHash,
        p_submission_hash: submissionHash, p_previous_submission_hash: previousSubmissionHash,
        p_token_hash: tokenHash, p_name: name, p_email: email || null, p_message: message,
      }),
    });
    if (!insert.ok) {
      throw new Error(`Contact transaction HTTP ${insert.status}.`);
    }
    const result = await insert.json();
    if (result?.ok === false && result.reason === "rate_limited") {
      return jsonResponse(request, { error: "Too many messages right now. Please try again later." }, 429);
    }
    if (result?.ok === false && result.reason === "verification_reused") {
      return jsonResponse(request, { error: "Verification was already used. Complete a fresh check and try again." }, 403);
    }
    if (result?.ok !== true || typeof result.duplicate !== "boolean") {
      throw new Error("Invalid contact transaction receipt.");
    }
    if (result.duplicate) {
      return jsonResponse(request, { ok: true, duplicate: true,
        emailDelivery: { notification: "not_retried", confirmation: email ? "not_retried" : "not_requested" } });
    }
    const emailDelivery = await sendContactEmails(name, email, message);
    return jsonResponse(request, { ok: true, emailDelivery });
  } catch (error) {
    console.error("Contact submission failed:", error instanceof Error ? error.name : "UnknownError");
    return jsonResponse(request, { error: "Message status could not be confirmed. If you retry, use the same details to avoid duplicate messages." }, 502);
  }
});
