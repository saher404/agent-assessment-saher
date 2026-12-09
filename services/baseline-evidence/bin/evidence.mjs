#!/usr/bin/env node
// OctoBus 服务入口：把 lib/evidence.mjs 的纯逻辑挂到两个 unary 方法上。
import { GrpcError, defineService, grpcStatus, runServiceMain } from "@chaitin-ai/octobus-sdk";

import {
  CODES,
  EvidenceError,
  normalizeConfig,
  resolveChanges,
  resolveSnapshot,
} from "../lib/evidence.mjs";

const STATUS = {
  [CODES.INVALID_ARGUMENT]: grpcStatus.INVALID_ARGUMENT,
  [CODES.NOT_FOUND]: grpcStatus.NOT_FOUND,
  [CODES.UNAVAILABLE]: grpcStatus.UNAVAILABLE,
  [CODES.PERMISSION_DENIED]: grpcStatus.PERMISSION_DENIED,
};

function toGrpc(error) {
  if (error instanceof EvidenceError) {
    return new GrpcError(STATUS[error.code] ?? grpcStatus.INTERNAL, error.message);
  }
  // 未预期错误不把内部细节返回给调用方。
  return new GrpcError(grpcStatus.INTERNAL, "internal error");
}

function hostIdOf(request = {}) {
  return request.hostId ?? request.host_id;
}

const service = defineService({
  handlers: {
    "baseline.v1.EvidenceService/GetSnapshot": async (ctx) => {
      try {
        const limits = normalizeConfig(ctx.config || {});
        return await resolveSnapshot(limits, hostIdOf(ctx.request), ctx.request);
      } catch (error) {
        throw toGrpc(error);
      }
    },
    "baseline.v1.EvidenceService/GetChangeRecord": async (ctx) => {
      try {
        const limits = normalizeConfig(ctx.config || {});
        return await resolveChanges(limits, hostIdOf(ctx.request), ctx.request);
      } catch (error) {
        throw toGrpc(error);
      }
    },
  },
});

runServiceMain(service);
