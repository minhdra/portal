import { z } from "zod";
import { route } from "@/server/http";
import { fetchIconResponse } from "@/server/services/icon-fetch";

export const dynamic = "force-dynamic";

const Body = z.object({ url: z.string().trim().min(1, "Hãy nhập địa chỉ").max(2048, "Địa chỉ quá dài (tối đa 2048 ký tự)") });

/**
 * Lấy icon từ link (ảnh trực tiếp hoặc trang web). Trả ẢNH THÔ (Content-Type từ magic bytes) để trình duyệt tự thu nhỏ rồi
 * PUT như ảnh tải lên. Không lưu gì. Việc tải thật nằm ở container `fetcher` (ADR 0005).
 */
export const POST = route("required", async (c) => fetchIconResponse(c.user.id, (await c.body(Body)).url));
