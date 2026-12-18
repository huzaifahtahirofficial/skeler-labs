// Ported from api/internal/httpapi/community.go.

import type { FastifyInstance, FastifyReply } from "fastify";
import type { Api } from "../api.js";
import { fail, requireAdmin, sendError, sendJson } from "../http.js";
import { isStoreError, E } from "../errors.js";
import {
  communitySettings,
  saveCommunitySettings,
  type CommunitySettings,
} from "../store/settings.js";

type JsonObject = Record<string, unknown>;

function isHTTPURL(raw: string): boolean {
  return raw.startsWith("https://") || raw.startsWith("http://");
}

function isThumbnailURL(raw: string): boolean {
  if (isHTTPURL(raw)) return true;
  if (!raw.startsWith("/") || raw.startsWith("//")) return false;
  return !raw.includes("..");
}

function byteLen(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

function readString(obj: JsonObject, key: string): string | null {
  const v = obj[key];
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") return null;
  return v;
}

function decodeSettings(body: unknown): CommunitySettings | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const obj = body as JsonObject;
  const discordUrl = readString(obj, "discordUrl");
  const discordLogo = readString(obj, "discordLogo");
  const inviteIcon = readString(obj, "inviteIcon");
  const invitePopupIcon = readString(obj, "invitePopupIcon");
  if (
    discordUrl === null ||
    discordLogo === null ||
    inviteIcon === null ||
    invitePopupIcon === null
  ) {
    return null;
  }
  return { discordUrl, discordLogo, inviteIcon, invitePopupIcon };
}

function adminFail(reply: FastifyReply, err: unknown): FastifyReply {
  if (isStoreError(err, E.notFound)) {
    return sendError(reply, 404, "not_found", "Lab not found.");
  }
  if (isStoreError(err, E.slugTaken)) {
    return sendError(reply, 409, "slug_taken", "That slug is already in use. Pick another.");
  }
  return fail(reply, err);
}

export function registerCommunityRoutes(app: FastifyInstance, api: Api): void {
  void api;

  // handleCommunity returns the dashboard card configuration. It is public
  // because the Discord card is part of the dashboard shell, not an admin view.
  app.get("/api/community", async (_req, reply) => {
    try {
      const settings = await communitySettings();
      return sendJson(reply, 200, settings);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get(
    "/api/admin/community",
    { preHandler: requireAdmin },
    async (_req, reply) => {
      try {
        const settings = await communitySettings();
        return sendJson(reply, 200, settings);
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );

  app.put(
    "/api/admin/community",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const decoded = decodeSettings(req.body);
      if (!decoded) {
        return sendError(reply, 400, "invalid_body", "Send the four community card fields.");
      }

      const discordUrl = decoded.discordUrl.trim();
      const discordLogo = decoded.discordLogo.trim();
      const inviteIcon = decoded.inviteIcon.trim();
      const invitePopupIcon = decoded.invitePopupIcon.trim();

      if (discordUrl !== "" && !isHTTPURL(discordUrl)) {
        return sendError(
          reply,
          422,
          "invalid_discord_url",
          "The Discord address must start with http:// or https://.",
        );
      }
      if (!isThumbnailURL(discordLogo)) {
        return sendError(
          reply,
          422,
          "invalid_discord_logo",
          "The Discord logo must be an http(s) link or a path beginning with /.",
        );
      }
      if (!isThumbnailURL(inviteIcon)) {
        return sendError(
          reply,
          422,
          "invalid_invite_icon",
          "The invite icon must be an http(s) link or a path beginning with /.",
        );
      }
      if (!isThumbnailURL(invitePopupIcon)) {
        return sendError(
          reply,
          422,
          "invalid_invite_popup_icon",
          "The pop-up icon must be an http(s) link or a path beginning with /.",
        );
      }
      for (const value of [discordUrl, discordLogo, inviteIcon, invitePopupIcon]) {
        if (byteLen(value) > 500) {
          return sendError(
            reply,
            422,
            "url_too_long",
            "Keep each link under 500 characters.",
          );
        }
      }

      try {
        const saved = await saveCommunitySettings({
          discordUrl,
          discordLogo,
          inviteIcon,
          invitePopupIcon,
        });
        return sendJson(reply, 200, saved);
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );
}
