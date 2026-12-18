// Subscription grant/revoke store, ported from
// api/internal/store/subscriptions.go.

import { one } from "../db.js";
import { StoreError, E } from "../errors.js";
import { str, type Row } from "../row.js";
import { userByID } from "./auth.js";
import type { User } from "../models.js";

// GrantSubscription gives an account Pro access for a number of calendar
// months. Extending an active membership stacks the new months on top of the
// existing expiry instead of restarting it.
export async function grantSubscription(
  userId: string,
  months: number,
): Promise<User> {
  let row: Row | null;
  try {
    row = await one(
      `
		update users
		   set plan = 'premium',
		       plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
		           + make_interval(months => $2),
		       updated_at = now()
		 where id::text = $1
		returning id::text as id`,
      [userId, months],
    );
  } catch (err) {
    throw new Error(`grant subscription: ${errMessage(err)}`);
  }
  if (!row) {
    throw new StoreError(E.notFound);
  }
  return userByID(str(row.id));
}

// RevokeSubscription returns an account to the free plan immediately.
export async function revokeSubscription(userId: string): Promise<User> {
  let row: Row | null;
  try {
    row = await one(
      `
		update users
		   set plan = 'free', plan_expires_at = null, updated_at = now()
		 where id::text = $1
		returning id::text as id`,
      [userId],
    );
  } catch (err) {
    throw new Error(`revoke subscription: ${errMessage(err)}`);
  }
  if (!row) {
    throw new StoreError(E.notFound);
  }
  return userByID(str(row.id));
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
