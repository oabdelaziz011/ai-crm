import type { NextFunction, Request, Response } from "express";
import { logger } from "../lib/logger.js";
import { isOutboundDispatchPath, logOutbound400Response } from "../debug/omni-outbound-dispatch-audit.js";
import { applyApiCorsHeaders } from "./cors.js";

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function notFoundHandler(req: Request, res: Response): void {
  applyApiCorsHeaders(req, res);
  res.status(404).json({
    error: "not_found",
    message: "The requested resource was not found.",
    path: req.path,
    requestId: req.requestId,
  });
}

function bodyParserStatus(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const record = err as { status?: unknown; statusCode?: unknown; type?: unknown };
  const status =
    typeof record.status === "number"
      ? record.status
      : typeof record.statusCode === "number"
        ? record.statusCode
        : null;
  if (status === 413 && record.type === "entity.too.large") return 413;
  if (status === 400 && record.type === "entity.parse.failed") return 400;
  return null;
}

function isUriError(err: unknown): boolean {
  return err instanceof URIError || (err instanceof Error && err.name === "URIError");
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const parsedStatus = err instanceof HttpError ? null : bodyParserStatus(err);
  const uriError = isUriError(err);
  const statusCode = err instanceof HttpError ? err.statusCode : uriError ? 400 : parsedStatus ?? 500;
  const code =
    err instanceof HttpError
      ? err.code ?? "internal_error"
      : uriError
        ? "invalid_path"
        : statusCode === 413
          ? "payload_too_large"
          : statusCode === 400
            ? "invalid_json"
            : "internal_error";
  const message =
    err instanceof HttpError
      ? err.message
      : uriError
        ? "Request path is not valid."
        : statusCode === 413
          ? "Request body is too large."
          : statusCode === 400
            ? "Request body is not valid JSON."
            : "An unexpected error occurred.";

  if (statusCode >= 500) {
    logger.error(
      {
        err,
        requestId: req.requestId,
        correlationId: req.correlationId,
        method: req.method,
        path: req.path,
      },
      "Unhandled request error",
    );
  }

  if (res.headersSent) {
    return;
  }

  applyApiCorsHeaders(req, res);

  const responseBody = {
    error: code,
    message,
    requestId: req.requestId,
  };

  if (statusCode === 400 && isOutboundDispatchPath(req)) {
    logOutbound400Response({
      statusCode,
      responseBody,
      file: "error-handler.ts",
      function: "errorHandler",
      line: 58,
    });
  }

  res.status(statusCode).json(responseBody);
}
