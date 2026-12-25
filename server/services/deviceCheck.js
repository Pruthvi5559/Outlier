import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { sql } from "../config/db.js";
import { confirmDevice } from "./participation.js";

// A confirmed check shows that someone unlocked an enrolled device at that
// moment. It does not identify the person, and biometrics never leave the device.
const openCheck = async (id, user) => {
  if (typeof id !== "string" || !/^\d{1,18}$/.test(id)) return null;
  const [row] = await sql`SELECT id::text AS id,challenge FROM participation_requests
    WHERE id=${id}::bigint AND target_user_id=${user} AND kind='device' AND state IN ('open','no_response')`;
  return row;
};
const passkeys = (user) => sql`SELECT id,public_key,counter::int AS counter,transports
  FROM participation_passkeys WHERE user_id=${user}`;

export async function beginCheck(id, user, origin, enroll = false) {
  if (!origin || !(await openCheck(id, user.userId))) return false;
  const rpID = new URL(origin).hostname;
  const saved = enroll === true ? [] : await passkeys(user.userId);
  const options = saved.length
    ? await generateAuthenticationOptions({
        rpID,
        userVerification: "required",
        allowCredentials: saved.map((key) => ({ id: key.id, transports: key.transports })),
      })
    : await generateRegistrationOptions({
        rpName: "MigoMeet",
        rpID,
        userName: user.userName,
        userID: new TextEncoder().encode(user.userId).slice(0, 64),
        authenticatorSelection: { userVerification: "required", residentKey: "discouraged" },
      });
  // Storing the challenge on the request ties the unlock to this one check.
  await sql`UPDATE participation_requests SET challenge=${options.challenge} WHERE id=${id}::bigint`;
  return { enroll: !saved.length, options };
}

export async function finishCheck(id, userId, origin, credential) {
  const check = origin && (await openCheck(id, userId));
  if (!check?.challenge || typeof credential?.id !== "string") return false;
  // One attempt per challenge.
  await sql`UPDATE participation_requests SET challenge=NULL WHERE id=${id}::bigint`;
  const expected = {
    response: credential,
    expectedChallenge: check.challenge,
    expectedOrigin: origin,
    expectedRPID: new URL(origin).hostname,
    requireUserVerification: true,
  };
  try {
    if (credential.response?.attestationObject) {
      const { verified, registrationInfo } = await verifyRegistrationResponse(expected);
      if (!verified) return false;
      const key = registrationInfo.credential;
      await sql`INSERT INTO participation_passkeys(id,user_id,public_key,counter,transports)
        VALUES(${key.id},${userId},${Buffer.from(key.publicKey).toString("base64")},${key.counter},
          ${JSON.stringify(key.transports || [])}::jsonb) ON CONFLICT DO NOTHING`;
    } else {
      const key = (await passkeys(userId)).find((saved) => saved.id === credential.id);
      if (!key) return false;
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        ...expected,
        credential: {
          id: key.id,
          publicKey: new Uint8Array(Buffer.from(key.public_key, "base64")),
          counter: key.counter,
          transports: key.transports,
        },
      });
      if (!verified) return false;
      await sql`UPDATE participation_passkeys SET counter=${authenticationInfo.newCounter} WHERE id=${key.id}`;
    }
  } catch (error) {
    console.error("Device check failed", error.name, error.message);
    return false;
  }
  return confirmDevice(id, userId);
}
