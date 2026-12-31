import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }

}

function respond(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normalizeUsername(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

function validateUsername(value: unknown) {
  const username = normalizeUsername(value);
  if (!/^[a-z0-9._-]{3,50}$/.test(username)) {
    throw new HttpError(400, "Use a username with 3–50 letters, numbers, dots, underscores, or hyphens.");
  }
  return username;
}

function validatePassword(value: unknown) {
  const password = String(value ?? "");
  if (password.length < 10 || password.length > 128) {
    throw new HttpError(400, "Password must be between 10 and 128 characters.");
  }
  return password;
}

function normalizeCode(value: unknown) {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

async function hashCode(code: unknown) {
  const normalized = normalizeCode(code);
  if (normalized.length < 20 || normalized.length > 64) {
    throw new HttpError(400, "Enter a valid one-time code.");
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
  return hex.match(/.{1,4}/g)!.join("-");
}

function accountEmail(username: string) {
  return `${username}@users.kinangop.invalid`;
}

async function createAuthUser(username: string, displayName: string, password: string) {
  const { data, error } = await supabase.auth.admin.createUser({
    email: accountEmail(username),
    password,
    email_confirm: true,
    user_metadata: { username, display_name: displayName },
  });
  if (error) throw new HttpError(400, error.message);
  if (!data.user) throw new HttpError(500, "The account service did not create a user.");
  return data.user;
}

async function requireAdmin(request: Request) {
  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Sign in as an administrator.");

  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData.user) throw new HttpError(401, "Your session has expired. Sign in again.");

  const { data: profile, error } = await supabase.from("profiles")
    .select("id, username, display_name, role, status")
    .eq("id", authData.user.id)
    .maybeSingle();
  if (error) throw new HttpError(500, "Could not verify administrator access.");
  if (profile?.role !== "admin" || profile.status !== "active") {
    throw new HttpError(403, "Administrator access is required.");
  }
  return profile;
}

function inviteRecord(row: Record<string, unknown>) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    memberId: row.member_id,
    ward: row.ward,
    role: row.role,
    createdAt: row.created_at,
    expiresAt: new Date(String(row.expires_at)).getTime(),
    usedAt: row.used_at,
    revokedAt: row.revoked_at,
  };
}

function profileRecord(row: Record<string, unknown>) {
  const pagePermissions = Array.isArray(row.page_permissions) ? row.page_permissions.map(String) : [];
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    memberId: row.member_id,
    ward: row.ward,
    scope: row.scope,
    role: row.role,
    phone: row.phone || "",
    stationId: row.station_id || "",
    stationNumber: Number(row.station_number) || 0,
    pagePermissions,
    isAdmin: row.role === "admin",
    status: row.status,
    createdAt: row.created_at,
  };
}

async function handleAction(request: Request, body: Record<string, unknown>) {
  const action = String(body.action ?? "");

  if (action === "bootstrap_status") {
    const { count, error } = await supabase.from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("role", "admin");
    if (error) throw new HttpError(500, "Could not check administrator setup.");
    return { available: count === 0 };
  }

  if (action === "bootstrap_admin") {
    const expectedCode = Deno.env.get("ADMIN_BOOTSTRAP_CODE");
    if (!expectedCode) throw new HttpError(503, "Administrator setup is not configured.");
    const suppliedCode = String(body.bootstrapCode ?? "");
    if (suppliedCode.length < 32 || suppliedCode !== expectedCode) {
      throw new HttpError(403, "The administrator setup code is incorrect.");
    }

    const { count, error: countError } = await supabase.from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("role", "admin");
    if (countError) throw new HttpError(500, "Could not check initial administrator setup.");
    if (count) throw new HttpError(409, "An administrator account already exists.");

    const username = validateUsername(body.username);
    const displayName = String(body.displayName ?? "").trim();
    const password = validatePassword(body.password);
    if (!displayName || displayName.length > 100) throw new HttpError(400, "Enter an administrator name.");

    const user = await createAuthUser(username, displayName, password);
    const { error } = await supabase.from("profiles").insert({
      id: user.id,
      username,
      display_name: displayName,
      role: "admin",
      status: "active",
      scope: "Kinangop",
    });
    if (error) {
      await supabase.auth.admin.deleteUser(user.id);
      throw new HttpError(409, error.message);
    }
    return { created: true };
  }

  if (action === "redeem_invite") {
    const codeHash = await hashCode(body.code);
    const { data: invite, error } = await supabase.from("invitation_codes")
      .select("id, username, display_name, member_id, ward, role, expires_at, used_at, revoked_at")
      .eq("code_hash", codeHash)
      .maybeSingle();
    if (error) throw new HttpError(500, "Could not check the onboarding code.");
    if (!invite || invite.used_at || invite.revoked_at || new Date(invite.expires_at).getTime() <= Date.now()) {
      throw new HttpError(400, "That onboarding code is invalid, expired, or already used.");
    }

    const password = validatePassword(body.password);
    const user = await createAuthUser(invite.username, invite.display_name, password);
    const { error: profileError } = await supabase.from("profiles").insert({
      id: user.id,
      username: invite.username,
      display_name: invite.display_name,
      member_id: invite.member_id,
      ward: invite.ward,
      role: invite.role,
      status: "pending",
      scope: "Kinangop",
      page_permissions: invite.role === "agent"
        ? ["agent"]
        : ["overview", "search", "members", "stations", "events", "statistics", "growth", "settings"],
    });
    if (profileError) {
      await supabase.auth.admin.deleteUser(user.id);
      throw new HttpError(409, "This invitation could not create an account. Ask the administrator for a new code.");
    }

    const { data: usedInvite, error: updateError } = await supabase.from("invitation_codes")
      .update({ used_at: new Date().toISOString() })
      .eq("id", invite.id)
      .is("used_at", null)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();
    if (updateError || !usedInvite) {
      await supabase.from("profiles").delete().eq("id", user.id);
      await supabase.auth.admin.deleteUser(user.id);
      throw new HttpError(409, "That onboarding code has already been used.");
    }
    return { created: true, status: "pending" };
  }

  if (action === "redeem_password_reset") {
    const codeHash = await hashCode(body.code);
    const { data: resetCode, error } = await supabase.from("password_reset_codes")
      .select("id, profile_id, expires_at, used_at, revoked_at")
      .eq("code_hash", codeHash)
      .maybeSingle();
    if (error) throw new HttpError(500, "Could not check the password reset code.");
    if (!resetCode || resetCode.used_at || resetCode.revoked_at ||
      new Date(resetCode.expires_at).getTime() <= Date.now()) {
      throw new HttpError(400, "That password reset code is invalid, expired, or already used.");
    }

    const password = validatePassword(body.password);
    const { data: claimedCode, error: claimError } = await supabase.from("password_reset_codes")
      .update({ used_at: new Date().toISOString() })
      .eq("id", resetCode.id)
      .is("used_at", null)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();
    if (claimError || !claimedCode) throw new HttpError(409, "That password reset code has already been used.");

    const { error: passwordError } = await supabase.auth.admin.updateUserById(resetCode.profile_id, { password });
    if (passwordError) {
      await supabase.from("password_reset_codes").update({ used_at: null }).eq("id", resetCode.id);
      throw new HttpError(500, "Could not update the password. Ask an administrator for a new reset code.");
    }
    return { reset: true };
  }

  const admin = await requireAdmin(request);

  if (action === "create_invite") {
    const username = validateUsername(body.username);
    const memberId = String(body.memberId ?? "").trim();
    const ward = String(body.ward ?? "").trim();
    let displayName = String(body.displayName ?? "").trim();
    const role = String(body.role ?? "");
    const validWards = [
      "Engineer", "Gathara", "North Kinangop", "Murungaru",
      "Njabini/Kiburu", "Nyakio", "Githabai", "Magumu",
    ];
    if (!validWards.includes(ward) || !["staff", "agent"].includes(role)) {
      throw new HttpError(400, "Choose a valid Kinangop ward and account type.");
    }
    if (memberId) {
      const { data: campaign, error: campaignError } = await supabase.from("campaign_state")
        .select("payload")
        .eq("singleton", true)
        .single();
      if (campaignError) throw new HttpError(500, "Could not verify the linked member.");
      const members = Array.isArray(campaign.payload?.members) ? campaign.payload.members as Record<string, unknown>[] : [];
      const member = members.find(item => String(item.id) === memberId);
      if (!member || member.constituency !== "Kinangop" || member.ward !== ward) {
        throw new HttpError(400, "Choose an existing member from the selected Kinangop ward.");
      }
      displayName = String(member.name ?? "").trim();
    }
    if (!displayName || displayName.length > 100) {
      throw new HttpError(400, "Enter a valid user name.");
    }

    const { data: existingProfile, error: profileError } = await supabase.from("profiles")
      .select("id")
      .eq("username", username)
      .maybeSingle();
    if (profileError) throw new HttpError(500, "Could not check for an existing account.");
    if (existingProfile) throw new HttpError(409, "An account already exists for this username.");

    const { data: existingInvite, error: inviteCheckError } = await supabase.from("invitation_codes")
      .select("id")
      .eq("username", username)
      .is("used_at", null)
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .limit(1)
      .maybeSingle();
    if (inviteCheckError) throw new HttpError(500, "Could not check for an existing invitation.");
    if (existingInvite) throw new HttpError(409, "An unused invitation already exists for this username.");

    const code = newCode();
    const codeHash = await hashCode(code);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { data: invite, error } = await supabase.from("invitation_codes")
      .insert({
        username,
        display_name: displayName,
        member_id: memberId || null,
        ward,
        role,
        code_hash: codeHash,
        created_by: admin.id,
        expires_at: expiresAt,
      })
      .select("id, username, display_name, member_id, ward, role, created_at, expires_at, used_at, revoked_at")
      .single();
    if (error) throw new HttpError(500, "Could not create the onboarding code.");
    return { code, invite: inviteRecord(invite) };
  }

  if (action === "create_password_reset_code") {
    const profileId = String(body.profileId ?? "");
    const { data: profile, error: profileError } = await supabase.from("profiles")
      .select("id, username, role")
      .eq("id", profileId)
      .maybeSingle();
    if (profileError) throw new HttpError(500, "Could not find that account.");
    if (!profile || (profile.role === "admin" && profile.id === admin.id)) {
      throw new HttpError(400, "Choose a valid account to reset.");
    }

    const { error: revokeError } = await supabase.from("password_reset_codes")
      .update({ revoked_at: new Date().toISOString() })
      .eq("profile_id", profile.id)
      .is("used_at", null)
      .is("revoked_at", null);
    if (revokeError) throw new HttpError(500, "Could not invalidate the earlier reset code.");

    const code = newCode();
    const codeHash = await hashCode(code);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const { error } = await supabase.from("password_reset_codes").insert({
      profile_id: profile.id,
      code_hash: codeHash,
      created_by: admin.id,
      expires_at: expiresAt,
    });
    if (error) throw new HttpError(500, "Could not create the password reset code.");
    return {
      code,
      username: profile.username,
      expiresAt: new Date(expiresAt).getTime(),
    };
  }

  if (action === "list_access") {
    const [{ data: profiles, error: profilesError }, { data: invites, error: invitesError }] = await Promise.all([
      supabase.from("profiles")
        .select("id, username, display_name, member_id, ward, role, status, scope, phone, station_id, station_number, page_permissions, created_at")
        .order("created_at", { ascending: true }),
      supabase.from("invitation_codes")
        .select("id, username, display_name, member_id, ward, role, created_at, expires_at, used_at, revoked_at")
        .order("created_at", { ascending: false }),
    ]);
    if (profilesError || invitesError) throw new HttpError(500, "Could not load account access.");
    return {
      accounts: (profiles ?? []).map(profileRecord),
      invites: (invites ?? []).map(inviteRecord),
    };
  }

  if (action === "update_user_status") {
    const profileId = String(body.profileId ?? "");
    const status = String(body.status ?? "");
    if (!["active", "disabled"].includes(status)) {
      throw new HttpError(400, "Choose a valid account status.");
    }
    const { data: profile, error: profileError } = await supabase.from("profiles")
      .select("id, role")
      .eq("id", profileId)
      .maybeSingle();
    if (profileError) throw new HttpError(500, "Could not find that account.");
    if (!profile || profile.role === "admin" || profile.id === admin.id) {
      throw new HttpError(400, "That administrator account cannot be changed here.");
    }
    const { error } = await supabase.from("profiles").update({ status }).eq("id", profile.id);
    if (error) throw new HttpError(500, "Could not update account access.");
    return { updated: true };
  }

  if (action === "update_user_details") {
    const profileId = String(body.profileId ?? "");
    const displayName = String(body.displayName ?? "").trim();
    const phone = String(body.phone ?? "").trim();
    const ward = String(body.ward ?? "").trim();
    const stationId = String(body.stationId ?? "").trim();
    const stationNumber = Number(body.stationNumber) || 0;
    const pagePermissions = Array.isArray(body.pagePermissions)
      ? body.pagePermissions.map(String).filter(value =>
        ["overview", "search", "members", "stations", "events", "statistics", "growth", "submissions", "access", "settings", "agent"].includes(value)
      )
      : [];
    const validWards = ["Engineer", "Gathara", "North Kinangop", "Murungaru", "Njabini/Kiburu", "Nyakio", "Githabai", "Magumu"];
    const compactPhone = phone.replace(/[\s().-]/g, "");
    if (!displayName || displayName.length > 100 || !validWards.includes(ward)) {
      throw new HttpError(400, "Enter a valid user name and Kinangop ward.");
    }
    if (phone && !/^\+?\d{7,15}$/.test(compactPhone)) {
      throw new HttpError(400, "Enter a valid telephone number.");
    }
    const { data: profile, error: profileError } = await supabase.from("profiles")
      .select("id, role")
      .eq("id", profileId)
      .maybeSingle();
    if (profileError) throw new HttpError(500, "Could not find that account.");
    if (!profile || profile.role === "admin" || profile.id === admin.id) {
      throw new HttpError(400, "That administrator account cannot be changed here.");
    }
    if (stationId) {
      const { data: campaign, error: campaignError } = await supabase.from("campaign_state")
        .select("payload")
        .eq("singleton", true)
        .single();
      if (campaignError) throw new HttpError(500, "Could not verify the polling centre.");
      const stations = Array.isArray(campaign.payload?.stations) ? campaign.payload.stations as Record<string, unknown>[] : [];
      const station = stations.find(item => String(item.id) === stationId);
      const stationCount = Number(station?.stationCount) || 1;
      if (!station || station.constituency !== "Kinangop" || station.ward !== ward ||
        (stationNumber && (!Number.isSafeInteger(stationNumber) || stationNumber < 1 || stationNumber > stationCount))) {
        throw new HttpError(400, "Choose a valid polling station number at the selected centre.");
      }
    } else if (stationNumber) {
      throw new HttpError(400, "Choose a polling centre before assigning a polling station number.");
    }
    const { error } = await supabase.from("profiles").update({
      display_name: displayName,
      phone: compactPhone || null,
      ward,
      station_id: stationId || null,
      station_number: stationNumber || null,
      page_permissions: [...new Set(pagePermissions)],
    }).eq("id", profile.id);
    if (error) throw new HttpError(500, "Could not save user details.");
    await supabase.auth.admin.updateUserById(profile.id, { user_metadata: { display_name: displayName } });
    return { updated: true };
  }

  if (action === "revoke_invite") {
    const inviteId = String(body.inviteId ?? "");
    const { data: invite, error } = await supabase.from("invitation_codes")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", inviteId)
      .is("used_at", null)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw new HttpError(500, "Could not revoke the onboarding code.");
    if (!invite) throw new HttpError(404, "That invitation is already used or revoked.");
    return { revoked: true };
  }

  throw new HttpError(400, "Unknown account action.");
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return respond(405, { error: "Use POST for this endpoint." });

  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpError(400, "Send a JSON request.");
    }
    return respond(200, await handleAction(request, body));
  } catch (error) {
    if (error instanceof HttpError) return respond(error.status, { error: error.message });
    console.error("auth-codes request failed", error);
    return respond(500, { error: "The account request failed. Try again or contact an administrator." });
  }
});
