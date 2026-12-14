import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { CreateWebhookEndpointDto } from "./create-webhook-endpoint.dto";

async function validateUrl(url: string): Promise<number> {
  const dto = plainToInstance(CreateWebhookEndpointDto, { url, events: ["deal.created"] });
  return (await validate(dto, { whitelist: true })).length;
}

describe("CreateWebhookEndpointDto", () => {
  it.each([
    "http://n8n:5678/webhook/abc",
    "http://n8n-e2e:5678/webhook/abc",
    "http://localhost:5678/webhook/abc",
    "https://localhost/webhook/abc",
    "https://hooks.nolvi.example/webhook/abc",
  ])("accepte l'URL absolue HTTP(S) %s", async (url) => {
    expect(await validateUrl(url)).toBe(0);
  });

  it.each([
    "not-a-url",
    "ftp://example.com/webhook",
    "//example.com/webhook",
    "https://",
  ])("rejette l'URL malformée ou non HTTP(S) %s", async (url) => {
    expect(await validateUrl(url)).toBeGreaterThan(0);
  });
});
