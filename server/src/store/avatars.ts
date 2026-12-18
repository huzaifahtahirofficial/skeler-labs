// Avatar library store, ported from api/internal/store/avatars.go.

import { q, one, exec } from "../db.js";
import { StoreError, E } from "../errors.js";
import { str, num, bool, isUniqueViolation, type Row } from "../row.js";
import type { AvatarOption, AvatarInput } from "../models.js";

const avatarColumns = `
    a.id::text as id, a.slug, a.name, a.image_url, a.sort_order, a.is_active`;

const avatarReturning = `
    id::text as id, slug, name, image_url, sort_order, is_active`;

// Avatars lists the public library. Only active options are offered to
// players; the admin list includes retired options with usage counts.
export async function avatars(): Promise<AvatarOption[]> {
  return listAvatars(true);
}

// AdminAvatars lists every avatar option with the number of accounts using it.
export async function adminAvatars(): Promise<AvatarOption[]> {
  return listAvatars(false);
}

async function listAvatars(publicOnly: boolean): Promise<AvatarOption[]> {
  const filter = publicOnly ? " where a.is_active" : "";
  let rows: Row[];
  try {
    rows = await q(`
		select ` + avatarColumns + `,
			(select count(*)::int from users u where u.avatar_id = a.id) as usage
		from avatar_options a` + filter + `
		order by a.sort_order asc, a.name asc`);
  } catch (err) {
    throw new Error(`avatars: ${errMessage(err)}`);
  }

  const options: AvatarOption[] = [];
  for (const row of rows) {
    options.push({
      id: str(row.id),
      slug: str(row.slug),
      name: str(row.name),
      imageUrl: str(row.image_url),
      sortOrder: num(row.sort_order),
      isActive: bool(row.is_active),
      usage: num(row.usage),
    });
  }
  return options;
}

function scanAvatar(row: Row): AvatarOption {
  return {
    id: str(row.id),
    slug: str(row.slug),
    name: str(row.name),
    imageUrl: str(row.image_url),
    sortOrder: num(row.sort_order),
    isActive: bool(row.is_active),
    usage: 0,
  };
}

export async function adminCreateAvatar(input: AvatarInput): Promise<AvatarOption> {
  let row: Row | null;
  try {
    row = await one(
      `
		insert into avatar_options (slug, name, image_url, sort_order, is_active)
		values ($1, $2, $3, $4, $5)
		returning ` + avatarReturning,
      [input.slug, input.name, input.imageUrl, input.sortOrder, input.isActive],
    );
  } catch (err) {
    throw wrapAvatarErr(err, "insert avatar");
  }
  if (!row) throw new Error("insert avatar: no row returned");
  return scanAvatar(row);
}

export async function adminUpdateAvatar(
  id: string,
  input: AvatarInput,
): Promise<AvatarOption> {
  let row: Row | null;
  try {
    row = await one(
      `
		update avatar_options
		   set slug = $2, name = $3, image_url = $4, sort_order = $5,
		       is_active = $6, updated_at = now()
		 where id::text = $1
		returning ` + avatarReturning,
      [id, input.slug, input.name, input.imageUrl, input.sortOrder, input.isActive],
    );
  } catch (err) {
    throw wrapAvatarErr(err, "update avatar");
  }
  if (!row) {
    throw new StoreError(E.notFound);
  }
  return scanAvatar(row);
}

// AdminDeleteAvatar removes an option. Accounts using it fall back to the
// initials avatar through the foreign key's on delete set null behaviour.
export async function adminDeleteAvatar(id: string): Promise<void> {
  let affected: number;
  try {
    affected = await exec(`delete from avatar_options where id::text = $1`, [id]);
  } catch (err) {
    throw new Error(`delete avatar: ${errMessage(err)}`);
  }
  if (affected === 0) {
    throw new StoreError(E.notFound);
  }
}

function wrapAvatarErr(err: unknown, action: string): Error {
  if (isUniqueViolation(err)) {
    return new StoreError(E.avatarSlugTaken);
  }
  return new Error(`${action}: ${errMessage(err)}`);
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
