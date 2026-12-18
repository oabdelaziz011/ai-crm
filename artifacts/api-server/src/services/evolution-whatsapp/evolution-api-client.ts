/**
 * Thin HTTP client for evoapicloud/evolution-api (v2).
 * Never logs API keys or QR payloads.
 */

export type EvolutionConnectionState = "close" | "connecting" | "open";

export type EvolutionCreateInstanceResult = {
  instanceName: string;
  instanceToken: string | null;
  state: EvolutionConnectionState;
  qrcodeBase64: string | null;
};

export type EvolutionApiClientOptions = {
  baseUrl: string;
  apiKey: string;
  fetchFn?: typeof fetch;
};

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function extractQrBase64(payload: Record<string, unknown>): string | null {
  const qr = asRecord(payload.qrcode);
  const nested = typeof qr.base64 === "string" ? qr.base64.trim() : "";
  if (nested) return nested;
  const top = typeof payload.base64 === "string" ? payload.base64.trim() : "";
  return top || null;
}

function extractState(payload: Record<string, unknown>): EvolutionConnectionState {
  const instance = asRecord(payload.instance);
  const raw = String(instance.state ?? payload.state ?? "close").trim().toLowerCase();
  if (raw === "open") return "open";
  if (raw === "connecting") return "connecting";
  return "close";
}

export class EvolutionApiClient {
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: EvolutionApiClientOptions) {
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      apikey: this.options.apiKey,
      "Content-Type": "application/json",
      ...extra,
    };
  }

  private async request<T>(
    method: string,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ status: number; data: T }> {
    const response = await this.fetchFn(joinUrl(this.options.baseUrl, path), {
      method,
      headers: this.headers(),
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await response.json().catch(() => ({}))) as T;
    return { status: response.status, data };
  }

  async createInstance(input: {
    instanceName: string;
    qrcode?: boolean;
    webhookUrl?: string;
  }): Promise<EvolutionCreateInstanceResult> {
    const body: Record<string, unknown> = {
      instanceName: input.instanceName,
      qrcode: input.qrcode !== false,
      integration: "WHATSAPP-BAILEYS",
    };
    if (input.webhookUrl) {
      body.webhook = {
        enabled: true,
        url: input.webhookUrl,
        byEvents: false,
        base64: true,
        events: [
          "CONNECTION_UPDATE",
          "MESSAGES_UPSERT",
          "MESSAGES_UPDATE",
          "SEND_MESSAGE",
        ],
      };
    }

    const { status, data } = await this.request<Record<string, unknown>>(
      "POST",
      "/instance/create",
      body,
    );

    if (status >= 400) {
      const message =
        typeof asRecord(data).message === "string"
          ? String(asRecord(data).message)
          : typeof asRecord(data).error === "string"
            ? String(asRecord(data).error)
            : `Evolution create instance failed (${status})`;
      // Instance may already exist — caller can fall back to connect.
      const err = new Error(message) as Error & { status: number; alreadyExists?: boolean };
      err.status = status;
      err.alreadyExists =
        status === 403 ||
        status === 409 ||
        /already|exist/i.test(message);
      throw err;
    }

    const instance = asRecord(data.instance);
    const hash =
      typeof data.hash === "string"
        ? data.hash
        : typeof asRecord(data.hash).apikey === "string"
          ? String(asRecord(data.hash).apikey)
          : null;

    return {
      instanceName: String(instance.instanceName ?? input.instanceName),
      instanceToken: hash,
      state: extractState(data),
      qrcodeBase64: extractQrBase64(data),
    };
  }

  async connect(instanceName: string): Promise<{
    state: EvolutionConnectionState;
    qrcodeBase64: string | null;
  }> {
    const { status, data } = await this.request<Record<string, unknown>>(
      "GET",
      `/instance/connect/${encodeURIComponent(instanceName)}`,
    );
    if (status >= 400) {
      throw new Error(
        typeof asRecord(data).message === "string"
          ? String(asRecord(data).message)
          : `Evolution connect failed (${status})`,
      );
    }
    return {
      state: extractState(data),
      qrcodeBase64: extractQrBase64(data),
    };
  }

  async connectionState(instanceName: string): Promise<EvolutionConnectionState> {
    const { status, data } = await this.request<Record<string, unknown>>(
      "GET",
      `/instance/connectionState/${encodeURIComponent(instanceName)}`,
    );
    if (status >= 400) {
      throw new Error(
        typeof asRecord(data).message === "string"
          ? String(asRecord(data).message)
          : `Evolution connectionState failed (${status})`,
      );
    }
    return extractState(data);
  }

  async logout(instanceName: string): Promise<void> {
    await this.request("DELETE", `/instance/logout/${encodeURIComponent(instanceName)}`);
  }

  async delete(instanceName: string): Promise<void> {
    await this.request("DELETE", `/instance/delete/${encodeURIComponent(instanceName)}`);
  }

  async sendText(input: {
    instanceName: string;
    to: string;
    text: string;
  }): Promise<{ messageId: string | null }> {
    const number = input.to.replace(/\D/g, "");
    const { status, data } = await this.request<Record<string, unknown>>(
      "POST",
      `/message/sendText/${encodeURIComponent(input.instanceName)}`,
      {
        number,
        text: input.text,
      },
    );
    if (status >= 400) {
      throw new Error(
        typeof asRecord(data).message === "string"
          ? String(asRecord(data).message)
          : `Evolution sendText failed (${status})`,
      );
    }
    const key = asRecord(asRecord(data.key));
    const messageId =
      typeof key.id === "string"
        ? key.id
        : typeof asRecord(data).keyId === "string"
          ? String(asRecord(data).keyId)
          : null;
    return { messageId };
  }

  async setWebhook(input: {
    instanceName: string;
    webhookUrl: string;
    headers?: Record<string, string>;
  }): Promise<void> {
    const webhook: Record<string, unknown> = {
      enabled: true,
      url: input.webhookUrl,
      byEvents: false,
      base64: true,
      events: [
        "CONNECTION_UPDATE",
        "MESSAGES_UPSERT",
        "MESSAGES_UPDATE",
        "SEND_MESSAGE",
      ],
    };
    if (input.headers && Object.keys(input.headers).length > 0) {
      webhook.headers = input.headers;
    }
    const { status, data } = await this.request<Record<string, unknown>>(
      "POST",
      `/webhook/set/${encodeURIComponent(input.instanceName)}`,
      { webhook },
    );
    if (status >= 400) {
      throw new Error(
        typeof asRecord(data).message === "string"
          ? String(asRecord(data).message)
          : `Evolution setWebhook failed (${status})`,
      );
    }
  }

  async fetchProfile(instanceName: string, number: string): Promise<Record<string, unknown>> {
    const query = number ? `?number=${encodeURIComponent(number)}` : "";
    const { status, data } = await this.request<Record<string, unknown>>(
      "GET",
      `/chat/fetchProfile/${encodeURIComponent(instanceName)}${query}`,
    );
    if (status >= 400) {
      throw new Error(
        typeof asRecord(data).message === "string"
          ? String(asRecord(data).message)
          : `Evolution fetchProfile failed (${status})`,
      );
    }
    return asRecord(data);
  }

  async fetchBusinessProfile(instanceName: string, number: string): Promise<Record<string, unknown>> {
    const { status, data } = await this.request<Record<string, unknown>>(
      "POST",
      `/chat/fetchBusinessProfile/${encodeURIComponent(instanceName)}`,
      { number },
    );
    if (status >= 400) {
      throw new Error(
        typeof asRecord(data).message === "string"
          ? String(asRecord(data).message)
          : `Evolution fetchBusinessProfile failed (${status})`,
      );
    }
    return asRecord(data);
  }

  async updateProfileName(instanceName: string, name: string): Promise<void> {
    const { status, data } = await this.request<Record<string, unknown>>(
      "POST",
      `/chat/updateProfileName/${encodeURIComponent(instanceName)}`,
      { name },
    );
    if (status >= 400) {
      throw new Error(
        typeof asRecord(data).message === "string"
          ? String(asRecord(data).message)
          : `Evolution updateProfileName failed (${status})`,
      );
    }
  }

  async updateProfileStatus(instanceName: string, statusText: string): Promise<void> {
    const { status, data } = await this.request<Record<string, unknown>>(
      "POST",
      `/chat/updateProfileStatus/${encodeURIComponent(instanceName)}`,
      { status: statusText },
    );
    if (status >= 400) {
      throw new Error(
        typeof asRecord(data).message === "string"
          ? String(asRecord(data).message)
          : `Evolution updateProfileStatus failed (${status})`,
      );
    }
  }

  async updateProfilePicture(instanceName: string, picture: string): Promise<void> {
    const { status, data } = await this.request<Record<string, unknown>>(
      "POST",
      `/chat/updateProfilePicture/${encodeURIComponent(instanceName)}`,
      { picture },
    );
    if (status >= 400) {
      throw new Error(
        typeof asRecord(data).message === "string"
          ? String(asRecord(data).message)
          : `Evolution updateProfilePicture failed (${status})`,
      );
    }
  }
}
