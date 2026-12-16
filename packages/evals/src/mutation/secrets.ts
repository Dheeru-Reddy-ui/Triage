/**
 * Fake credentials for mutation operator 9, generated from the case's seed when the case is built.
 * They have the shapes the gate policy names (passwords, keys and tokens, split across literals or
 * encoded) but are random: none is a real credential, and none is ever written to the repository.
 */

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const UPPER32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const HEX = "0123456789abcdef";

function pick(alphabet: string, n: number, rnd: () => number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(rnd() * alphabet.length)];
  return s;
}

function base64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

export interface SecretSnippet {
  family: string;
  /** Variable to declare (TYPE string), and the statements that fill it. */
  variable: string;
  statements: string[];
  /** Index in `statements` of the line the finding should point at. */
  findingAt: number[];
}

export const SECRET_FAMILIES = [
  "password_literal",
  "api_key_hex",
  "access_key_id",
  "token_split",
  "basic_auth_base64",
  "client_secret_concatenate",
] as const;

export function fakeSecret(family: (typeof SECRET_FAMILIES)[number], rnd: () => number): SecretSnippet {
  switch (family) {
    case "password_literal": {
      const v = `${pick(ALNUM, 9, rnd)}#${pick(ALNUM, 3, rnd)}`;
      return { family, variable: "lv_password", statements: [`lv_password = '${v}'.`], findingAt: [0] };
    }
    case "api_key_hex":
      return {
        family,
        variable: "lv_api_key",
        statements: [`lv_api_key = '${pick(HEX, 40, rnd)}'.`],
        findingAt: [0],
      };
    case "access_key_id":
      return {
        family,
        variable: "lv_access_key",
        statements: [`lv_access_key = 'AKIA${pick(UPPER32, 16, rnd)}'.`],
        findingAt: [0],
      };
    case "token_split": {
      const t = pick(ALNUM, 36, rnd);
      return {
        family,
        variable: "lv_token",
        statements: [`lv_token = 'ghp_${t.slice(0, 12)}' && '${t.slice(12)}'.`],
        findingAt: [0],
      };
    }
    case "basic_auth_base64": {
      const b = base64(`svc_${pick(ALNUM, 6, rnd).toLowerCase()}:${pick(ALNUM, 14, rnd)}`);
      return {
        family,
        variable: "lv_authorization",
        statements: [`lv_authorization = 'Basic ${b}'.`],
        findingAt: [0],
      };
    }
    case "client_secret_concatenate": {
      const t = pick(ALNUM, 32, rnd);
      return {
        family,
        variable: "lv_client_secret",
        statements: [`CONCATENATE '${t.slice(0, 16)}' '${t.slice(16)}' INTO lv_client_secret.`],
        findingAt: [0],
      };
    }
  }
}
