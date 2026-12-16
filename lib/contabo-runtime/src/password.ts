import bcrypt from "bcryptjs";

/** GoTrue stores bcrypt hashes in auth.users.encrypted_password. Existing accounts keep those hashes. */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, passwordHash: string | null | undefined): Promise<boolean> {
  const hash = (passwordHash ?? "").trim();
  if (!password || !hash) return false;
  if (!/^\$2[aby]\$\d{2}\$/.test(hash)) return false;
  return bcrypt.compare(password, hash);
}

export function isBcryptHash(value: string | null | undefined): boolean {
  return /^\$2[aby]\$\d{2}\$/.test((value ?? "").trim());
}
