import { z } from "zod";
import { ApiError } from "../../../http/errors";
import { signCheckinBody } from "../../../infrastructure/hmac";
import { courseSchema, identitySchema } from "./schema";
import { IclassNodePool, type IclassNodeEnv } from "./node-pool";

type ClientEnv = IclassNodeEnv;
const responseSchema = z.object({ code: z.number(), success: z.boolean(), data: z.unknown() });
const userErrorSchema = z.object({ userMessage: z.string().trim().min(1).max(200) });

export const reasonError = (
  reason: string,
  message: string,
  status: 403 | 404 | 409 | 502 | 503 = 502,
) => new ApiError(message, status, { reason });
export class IclassClient {
  constructor(
    private readonly env: ClientEnv,
    private readonly now: () => Date,
  ) {}
  async identity(loginName: string) {
    const data = await this.request("/internal/iclass/identity", "identity", { loginName });
    const parsed = identitySchema.safeParse(data);
    if (!parsed.success)
      throw reasonError("ICLASS_INVALID_RESPONSE", "iClass 返回的身份信息不完整，请重试");
    return parsed.data;
  }
  async schedule(loginName: string, date: string) {
    const data = await this.request(
      "/internal/iclass/course-schedules",
      "schedule",
      { loginName, date },
    );
    const parsed = z.array(courseSchema).safeParse(data);
    if (!parsed.success)
      throw reasonError("ICLASS_INVALID_RESPONSE", "课表服务返回无效数据");
    return parsed.data;
  }
  async sign(loginName: string, courseScheduleId: string) {
    const data = await this.request("/internal/iclass/sign-ins", "sign", {
      loginName,
      courseScheduleId,
    });
    const parsed = z
      .object({
        courseScheduleId: z.string(),
        stuSignId: z.string().optional(),
        stuSignStatus: z.string().optional(),
      })
      .safeParse(data);
    if (!parsed.success || parsed.data.courseScheduleId !== courseScheduleId)
      throw reasonError(
        "SIGN_RESULT_UNKNOWN",
        "签到结果未确认，请刷新课表查看",
      );
    return parsed.data;
  }
  private async request(
    path: string,
    operation: "identity" | "schedule" | "sign",
    input: { loginName: string } & Record<string, string>,
  ): Promise<unknown> {
    const {
      ICLASS_SERVICE_BASE_URL: base,
      ICLASS_SERVICE_SECRET: secret,
    } = this.env;
    let pool: IclassNodePool;
    try { pool = new IclassNodePool(this.env); }
    catch {
      throw reasonError("ICLASS_UNAVAILABLE", "iClass 服务尚未配置", 503);
    }
    const method = operation === "schedule" ? "GET" : "POST";
    const url = new URL(path, base);
    const body = method === "POST" ? JSON.stringify(input) : "";
    if (method === "GET")
      Object.entries(input).forEach(([name, value]) =>
        url.searchParams.set(name, value),
      );
    const timestamp = String(this.now().getTime());
    const headers = {
      "Content-Type": "application/json",
      "X-Service-ID": "iclass-service",
      "X-Timestamp": timestamp,
      "X-Signature": await signCheckinBody(secret, timestamp, body),
    };
    let response: Response;
    try {
      const request = new Request(url, {
        method,
        headers,
        ...(method === "POST" ? { body } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(25_000),
      });
      response = await pool.fetch(request, input.loginName, operation);
    } catch {
      throw reasonError(
        operation === "sign" ? "SIGN_RESULT_UNKNOWN" : "ICLASS_NETWORK_ERROR",
        operation === "sign"
          ? "签到结果未确认，请刷新课表查看"
          : "iClass 服务连接失败，请重试",
      );
    }
    let payload: z.infer<typeof responseSchema>;
    try {
      payload = responseSchema.parse(await response.json());
    } catch {
      throw reasonError(
        operation === "sign" ? "SIGN_RESULT_UNKNOWN" : "ICLASS_INVALID_RESPONSE",
        "服务返回无效响应，请刷新后重试",
      );
    }
    if (response.ok && payload.code === 0 && payload.success === true)
      return payload.data;
    const userError = userErrorSchema.safeParse(payload.data);
    const userMessage = !payload.success && userError.success ? userError.data.userMessage : undefined;
    const upstreamError = (reason: string, fallback: string, status?: Parameters<typeof reasonError>[2]) =>
      reasonError(reason, userMessage ?? fallback, status);
    switch (payload.code) {
      case 2002:
        throw upstreamError(
          "ICLASS_AUTHORIZATION_INVALID",
          "iClass 授权已失效，请在 App 内重新授权",
          403,
        );
      case 2003:
        throw upstreamError("SIGN_REJECTED", "iClass 拒绝本次签到", 409);
      case 2004:
        throw upstreamError(
          "SIGN_RESULT_UNKNOWN",
          "签到结果未确认，请刷新课表查看",
        );
      case 1004:
        throw upstreamError("ICLASS_BUSY", "iClass 服务繁忙，请稍后重试", 503);
      case 2001:
        throw upstreamError(
          "ICLASS_UNAVAILABLE",
          "iClass 服务暂时无法连接校园网络",
          503,
        );
      default:
        throw upstreamError(
          "ICLASS_UPSTREAM_ERROR",
          "iClass 服务暂时不可用，请稍后重试",
        );
    }
  }
}
