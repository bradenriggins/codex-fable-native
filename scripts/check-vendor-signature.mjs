import { spawnSync } from "node:child_process";

export function parseCodesignDetails(text) {
  const identifier = text.match(/^Identifier=(.+)$/m)?.[1]?.trim();
  const teamId = text.match(/^TeamIdentifier=(.+)$/m)?.[1]?.trim();
  const authorities = [...text.matchAll(/^Authority=(.+)$/gm)].map((match) => match[1].trim());
  return { identifier, teamId, authorities };
}

export function verifyVendorSignature(target, expectedIdentifier, expectedTeamId, codesign = "/usr/bin/codesign") {
  const verify = spawnSync(codesign, ["--verify", "--deep", "--strict", "--verbose=2", target], { encoding: "utf8" });
  if (verify.status !== 0) throw new Error(`code signature verification failed for ${target}`);
  const details = spawnSync(codesign, ["-dv", "--verbose=4", target], { encoding: "utf8" });
  if (details.status !== 0) throw new Error(`code signature identity is unavailable for ${target}`);
  const parsed = parseCodesignDetails(`${details.stdout}\n${details.stderr}`);
  if (parsed.identifier !== expectedIdentifier || parsed.teamId !== expectedTeamId) {
    throw new Error(`vendor identity mismatch for ${target}`);
  }
  if (!parsed.authorities.some((authority) => authority.includes(`(${expectedTeamId})`))) {
    throw new Error(`vendor authority mismatch for ${target}`);
  }
  return parsed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const [target, identifier, teamId] = process.argv.slice(2);
    if (!target || !identifier || !teamId) throw new Error("usage: check-vendor-signature.mjs TARGET IDENTIFIER TEAM_ID");
    process.stdout.write(`${JSON.stringify(verifyVendorSignature(target, identifier, teamId, process.env.FABLE_CODESIGN || "/usr/bin/codesign"))}\n`);
  } catch (error) {
    process.stderr.write(`vendor_signature_invalid: ${error.message}\n`);
    process.exitCode = 78;
  }
}
