import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * looksLikeCasualReply / looksLikeAgentIdentityQuestion are module-private.
 * Mirror production patterns so meta chat never becomes a catalog turn.
 */
function stripArabicTashkeel(value: string): string {
  return value.replace(/[\u064B-\u065F\u0670]/gu, "");
}

function looksLikeCasualReply(value: string): boolean {
  const trimmed = stripArabicTashkeel(value)
    .trim()
    .replace(/[!.,،?؟…]+$/gu, "")
    .trim();
  if (!trimmed) return false;
  return /^(?:هاي|هااي|هلا|أهل[اًا]?|اهلا|مرحبا|مرحباً?|hi|hello|hey|yes|ok|okay|أ?يوه|ايوه|تمام|ماشي|thanks|thank you|شكرا|شكراً?|متشكر|تسلم|سلام|السلام عليكم|(?:صباح|مساء)ا?\s*(?:الخير|النور|الفل|الورد)|ازيك|إزيك|عامل(?:ة)?\s+ايه|كيفك|كيف حالك|اخبارك|أخبارك|(?:انت|أنت|انتي|أنتي)?\s*ذكي(?:ة)?|(?:انت|أنت)?\s*(?:جامد|عظيم|تحفة|حلو|شاطر)|برافو|bravo|smart(?:\s+one)?|you(?:'re|\s+are)\s+smart|good\s+job|well\s+done)(?:\s+يا\s+\S+)?$/iu.test(
    trimmed,
  );
}

function looksLikeAgentIdentityQuestion(value: string): boolean {
  const trimmed = value
    .trim()
    .replace(/[!.,،?؟…]+$/gu, "")
    .trim();
  if (!trimmed) return false;
  if (/(?:احجز|أحجز|حجز|منتج|كتالوج|\bsku\b|جزم|كرسي|لبس|بيتزا|موبايل|ايفون)/iu.test(trimmed)) {
    return false;
  }
  return (
    /^(?:(?:طب|طيب|قولي|قولّي|لو\s*سمحت)\s+)*(?:انت|أنت|انتي|أنتي)\s*(?:مين|منو|ايه|إيه|ايش|وش)(?:\s+يا\s+\S+)?$/iu.test(
      trimmed,
    ) ||
    /^(?:(?:طب|طيب)\s+)*(?:مين|منو|من)\s*(?:انت|أنت|انتي|أنتي)(?:\s+يا\s+\S+)?$/iu.test(trimmed) ||
    /^(?:ايه|إيه|ايش|وش)\s*(?:هو\s+)?اسمك$/iu.test(trimmed) ||
    /^(?:عرف(?:ني)?|عرّف(?:ني)?)\s*(?:بنفسك|على\s*نفسك|نفسك)$/iu.test(trimmed) ||
    /^(?:who\s+are\s+you|what(?:'s|\s+is)\s+your\s+name|introduce\s+yourself)$/iu.test(trimmed)
  );
}

describe("casual compliment replies", () => {
  it("treats Arabic greetings with tanween/tashkeel as casual chat", () => {
    assert.equal(looksLikeCasualReply("مساء الخير"), true);
    assert.equal(looksLikeCasualReply("مساءً الخير"), true);
    assert.equal(looksLikeCasualReply("صباح الخير"), true);
    assert.equal(looksLikeCasualReply("صباحًا الخير"), true);
    assert.equal(looksLikeCasualReply("السلام عليكم"), true);
  });

  it("treats انت ذكي as casual chat, not a product turn", () => {
    assert.equal(looksLikeCasualReply("انت ذكي ؟"), true);
    assert.equal(looksLikeCasualReply("انت ذكي"), true);
    assert.equal(looksLikeCasualReply("ذكي"), true);
    assert.equal(looksLikeCasualReply("you are smart"), true);
    assert.equal(looksLikeCasualReply("عايز كرسي"), false);
    assert.equal(looksLikeCasualReply("جزه"), false);
  });

  it("keeps stripArabicTashkeel in production casual gate", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "tool-call-loop-service.ts"), "utf8");
    assert.match(source, /stripArabicTashkeel/);
    assert.match(source, /مساءً الخير/);
  });

  it("treats انت مين as agent identity, not a product title", () => {
    assert.equal(looksLikeAgentIdentityQuestion("انت مين"), true);
    assert.equal(looksLikeAgentIdentityQuestion("انت مين ؟"), true);
    assert.equal(looksLikeAgentIdentityQuestion("مين انت"), true);
    assert.equal(looksLikeAgentIdentityQuestion("who are you"), true);
    assert.equal(looksLikeAgentIdentityQuestion("عايز كرسي"), false);
    assert.equal(looksLikeAgentIdentityQuestion("جزه"), false);
  });

  it("keeps product tools blocked on casual chat in production", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "tool-call-loop-service.ts"), "utf8");
    assert.match(source, /ذكي/);
    assert.match(source, /looksLikeAgentIdentityQuestion/);
    assert.match(source, /أنا المساعد الذكي للشركة على الشات/);
    assert.match(source, /CASUAL_CHAT_BLOCKED_TOOLS[\s\S]*search_products/);
    assert.match(source, /Do not search or pitch catalog products/);
  });
});
