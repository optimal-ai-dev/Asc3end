import { describe, it, expect, afterEach } from "vitest";
import { isAdminUser, adminEmailAllowlist, isPremiumUser } from "./adminAccess.js";

const ORIGINAL = process.env.ADMIN_EMAILS;
const ORIGINAL_PREMIUM = process.env.PREMIUM_EMAILS;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = ORIGINAL;
  if (ORIGINAL_PREMIUM === undefined) delete process.env.PREMIUM_EMAILS;
  else process.env.PREMIUM_EMAILS = ORIGINAL_PREMIUM;
});

const confirmed = (email) => ({ email, email_confirmed_at: "2026-01-01T00:00:00Z" });

describe("isAdminUser", () => {
  it("is false for everyone when ADMIN_EMAILS is unset or empty", () => {
    delete process.env.ADMIN_EMAILS;
    expect(isAdminUser(confirmed("owner@example.com"))).toBe(false);
    process.env.ADMIN_EMAILS = " , ";
    expect(adminEmailAllowlist()).toEqual([]);
    expect(isAdminUser(confirmed("owner@example.com"))).toBe(false);
  });

  it("matches allowlisted emails case-insensitively, ignoring spaces", () => {
    process.env.ADMIN_EMAILS = "Owner@Example.com, second@example.com";
    expect(isAdminUser(confirmed("owner@example.com"))).toBe(true);
    expect(isAdminUser(confirmed("SECOND@example.com"))).toBe(true);
    expect(isAdminUser(confirmed("someone@example.com"))).toBe(false);
  });

  it("strips quotes pasted around the value", () => {
    process.env.ADMIN_EMAILS = '"owner@example.com"';
    expect(isAdminUser(confirmed("owner@example.com"))).toBe(true);
    process.env.ADMIN_EMAILS = "'owner@example.com', \"second@example.com\"";
    expect(isAdminUser(confirmed("second@example.com"))).toBe(true);
  });

  it("doesn't depend on email_confirmed_at being populated", () => {
    process.env.ADMIN_EMAILS = "owner@example.com";
    expect(isAdminUser({ email: "owner@example.com", email_confirmed_at: null })).toBe(true);
  });

  it("rejects missing users and emails", () => {
    process.env.ADMIN_EMAILS = "owner@example.com";
    expect(isAdminUser(null)).toBe(false);
    expect(isAdminUser({ email_confirmed_at: "2026-01-01T00:00:00Z" })).toBe(false);
    expect(isAdminUser({ email: "" })).toBe(false);
  });
});

describe("isPremiumUser", () => {
  it("matches PREMIUM_EMAILS the same way, and is false when unset", () => {
    delete process.env.PREMIUM_EMAILS;
    expect(isPremiumUser(confirmed("member@example.com"))).toBe(false);
    process.env.PREMIUM_EMAILS = ' "Member@Example.com" , other@example.com';
    expect(isPremiumUser(confirmed("member@example.com"))).toBe(true);
    expect(isPremiumUser(confirmed("stranger@example.com"))).toBe(false);
    expect(isPremiumUser(null)).toBe(false);
  });

  it("never makes someone an admin", () => {
    delete process.env.ADMIN_EMAILS;
    process.env.PREMIUM_EMAILS = "member@example.com";
    expect(isAdminUser(confirmed("member@example.com"))).toBe(false);
  });
});
