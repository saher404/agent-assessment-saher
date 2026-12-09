#!/usr/bin/env node
// OctoBus 服务入口：把 lib/triage.mjs 的纯逻辑挂到两个只读方法上。
import { GrpcError, defineService, grpcStatus, runServiceMain } from "@chaitin-ai/octobus-sdk";

import { CODES, TriageError, getCaseEvidence, listCases, normalizeConfig } from "../lib/triage.mjs";

const STATUS = {
  [CODES.INVALID_ARGUMENT]: grpcStatus.INVALID_ARGUMENT,
  [CODES.NOT_FOUND]: grpcStatus.NOT_FOUND,
  [CODES.UNAVAILABLE]: grpcStatus.UNAVAILABLE,
  [CODES.PERMISSION_DENIED]: grpcStatus.PERMISSION_DENIED,
};

function toGrpc(error) {
  if (error instanceof TriageError) {
    return new GrpcError(STATUS[error.code] ?? grpcStatus.INTERNAL, error.message);
  }
  // 未预期错误不把内部细节返回给调用方。
  return new GrpcError(grpcStatus.INTERNAL, "internal error");
}

const service = defineService({
  handlers: {
    "triage.v1.TriageService/ListCases": async (ctx) => {
      try {
        const limits = normalizeConfig(ctx.config || {});
        return await listCases(limits, ctx.request || {});
      } catch (error) {
        throw toGrpc(error);
      }
    },
    "triage.v1.TriageService/GetCaseEvidence": async (ctx) => {
      try {
        const limits = normalizeConfig(ctx.config || {});
        return await getCaseEvidence(limits, ctx.request || {});
      } catch (error) {
        throw toGrpc(error);
      }
    },
  },
});

runServiceMain(service);
