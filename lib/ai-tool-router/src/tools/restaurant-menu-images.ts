const MENU_IMAGE_REQUEST =
  /(?:منيو|المنيو|القائمة|القائمه|menu).{0,32}(?:صور|صورة|صوره|photos?|images?|pictures?)|(?:صور|صورة|صوره|photos?|images?|pictures?).{0,32}(?:منيو|المنيو|القائمة|القائمه|menu)/iu;

export type RestaurantMenuImage = {
  page: number;
  url: string;
  caption: string;
};

export function customerRequestedRestaurantMenuImage(text: string): boolean {
  return MENU_IMAGE_REQUEST.test(text.trim());
}

export function collectRestaurantMenuReplyImages(
  userText: string,
  images: ReadonlyArray<RestaurantMenuImage> | null | undefined,
): Array<{ url: string; caption: string }> {
  if (!customerRequestedRestaurantMenuImage(userText)) return [];
  return (images ?? [])
    .filter((image) => image.url.trim().startsWith("https://") || image.url.trim().startsWith("http://"))
    .slice(0, 5)
    .map((image) => ({ url: image.url.trim(), caption: image.caption }));
}

export function restaurantMenuImageBriefing(images: ReadonlyArray<RestaurantMenuImage> | null): string {
  if (!images) {
    return "Published menu images could not be loaded. If the customer asks for the menu photo, say the image is temporarily unavailable and offer the text menu. Do not invent a menu.";
  }
  if (images.length === 0) {
    return "No published original menu image is available for this restaurant. If the customer asks for the menu photo, say the image is unavailable and offer the published text menu. Do not send unpublished or other restaurants' images.";
  }
  return `Published original menu images available: ${images.length}. If the customer asks to see the menu photo, the channel will send those published pages. Do not claim the image was delivered unless the messaging provider confirms it. Also offer text browsing of the published menu.`;
}
