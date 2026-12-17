import { describe, expect, it } from "vitest";
import { ok, paginated } from "./api-response";

describe("api-response helpers", () => {
  describe("ok", () => {
    it("wraps data with success: true and omits meta", () => {
      const response = ok({ id: 1 });
      expect(response).toEqual({ success: true, data: { id: 1 } });
      expect("meta" in response).toBe(false);
    });
  });

  describe("paginated", () => {
    it("wraps list items with pagination meta", () => {
      expect(paginated([1, 2], 10, 2, 2)).toEqual({
        success: true,
        data: [1, 2],
        meta: { total: 10, page: 2, limit: 2 },
      });
    });

    it("preserves empty array in data when total is zero", () => {
      expect(paginated([], 0, 1, 20)).toEqual({
        success: true,
        data: [],
        meta: { total: 0, page: 1, limit: 20 },
      });
    });
  });
});
