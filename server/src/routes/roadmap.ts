// Ported from api/internal/httpapi/roadmap.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import {
  clientID,
  fail,
  pathParam,
  sendError,
  sendJson,
  viewerAccess,
} from "../http.js";
import { months, publicProfileByHandle, roadmap } from "../store/roadmap.js";

const handlePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{2,23}$/;

// handleMonths lists the calendar chapters used by the catalog month filter.
async function handleMonths(_api: Api, _req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  let list;
  try {
    list = await months();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items: list });
}

// handleRoadmap returns every published machine in drop order, including
// scheduled ones, with viewer-specific access.
async function handleRoadmap(_api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const [plan, admin] = viewerAccess(req);
  let labs;
  try {
    labs = await roadmap(clientID(req), plan, admin);
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items: labs });
}

// handlePublicProfile serves the signed-out shareable profile at /u/{handle}.
async function handlePublicProfile(_api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const handle = pathParam(req, "handle").trim();
  if (!handlePattern.test(handle)) {
    return sendError(reply, 404, "not_found", "No operator goes by that handle.");
  }

  let profile;
  try {
    profile = await publicProfileByHandle(handle);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 404, "not_found", "No operator goes by that handle.");
    }
    return fail(reply, err);
  }
  return sendJson(reply, 200, profile);
}

export function registerRoadmapRoutes(app: FastifyInstance, api: Api): void {
  app.get("/api/months", async (req, reply) => handleMonths(api, req, reply));
  app.get("/api/roadmap", async (req, reply) => handleRoadmap(api, req, reply));
  app.get("/api/u/:handle", async (req, reply) => handlePublicProfile(api, req, reply));
}
