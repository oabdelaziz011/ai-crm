import type { WebsiteContent, WebsiteSections } from "./website-model";

export type WebsiteCompletionContext = {
  companyName: string;
  headline: string;
  description: string;
  sections: WebsiteSections;
  content: WebsiteContent;
  serviceCount: number;
  productCount: number;
  restaurantItemCount: number;
  galleryCount: number;
  hoursCount: number;
  locationLine: string | null;
  chatReady: boolean;
};

const filled = (value: string | null | undefined) => Boolean(value?.trim());

/** Required content only. Optional styling never blocks a checkmark. */
export function websiteSectionComplete(id: string, ctx: WebsiteCompletionContext): boolean {
  const content = ctx.content;
  if (id === "header") return filled(ctx.companyName);
  if (id === "hero" || id === "hero-title" || id === "hero-text") return filled(ctx.headline) || filled(ctx.companyName);
  if (id === "hero-image") return filled(content.hero.imageUrl);
  if (id === "hero-buttons") return filled(content.hero.primaryCta) || filled(content.hero.secondaryCta) || content.header.showBooking;
  if (id === "social") return content.channels.some((channel) => filled(channel.value)) || filled(content.social.facebook) || filled(content.social.instagram) || filled(content.social.whatsapp);
  if (id === "section:about" || id === "about") return filled(ctx.description) || filled(content.about.heading) || content.about.bullets.length > 0 || filled(content.about.imageUrl);
  if (id === "section:features" || id === "features") return content.features.items.some((item) => filled(item.title));
  if (id === "section:services" || id === "services") return ctx.serviceCount > 0;
  if (id === "section:products" || id === "products") return ctx.productCount > 0 || content.shop?.enabled === true;
  if (id === "section:restaurant" || id === "restaurant") return ctx.restaurantItemCount > 0 || content.restaurant.orderButton?.enabled === true;
  if (id === "section:gallery" || id === "gallery") return ctx.galleryCount > 0;
  if (id === "section:testimonials" || id === "testimonials") return content.testimonials.items.some((item) => filled(item.quote));
  if (id === "section:hours" || id === "hours") return ctx.hoursCount > 0;
  if (id === "section:location" || id === "location") return filled(ctx.locationLine) || content.place.pins.length > 0 || filled(content.place.label);
  if (id === "section:contact" || id === "contact") return ctx.sections.contact;
  if (id === "section:booking" || id === "booking") return ctx.serviceCount > 0;
  if (id === "section:video" || id === "video") return filled(content.video.url);
  if (id === "chat") return ctx.chatReady && (content.chat.responseMode === "workflow" ? filled(content.chat.workflowId) : true);
  if (id.startsWith("service:") || id.startsWith("product:")) return true;
  return false;
}
