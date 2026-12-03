/**
 * The shape (width / height) every customer-facing picture is cropped to
 * before upload, so the customer app and site show it whole instead of
 * cutting it however it falls. One place for all of them: change a shape here
 * when the screen that shows it changes.
 *
 * Sources are the customer Flutter app (minto_user/lib/src/presentation/...)
 * and the customer web pages (Frontend/src/modules/Food/pages/user/...).
 */
export const IMAGE_ASPECTS = {
  /** Dish / menu item photo: 100x100 tile in food_item_card.dart, square
   *  thumbnails in restaurant_screen.dart and the web menu. */
  dish: 1,
  /** Food category: round 54x54 chip in home/widgets/category_list.dart and
   *  the home category row. */
  category: 1,
  /** Add-on: square thumbnail in the web cart (pages/user/cart/Cart.jsx). */
  addon: 1,
  /** Restaurant logo (profileImage): round badge in top_restaurant_card.dart
   *  (24px) and restaurant_screen.dart (42px). */
  restaurantLogo: 1,
  /** Restaurant cover photo: full-width x 175 header in restaurant_screen.dart
   *  and full-width x 205 media strip in home/widgets/restaurant_card.dart,
   *  both about 16:9 on a phone. */
  restaurantCover: 16 / 9,
  /** Home promotion banner: 5:3 card in home/widgets/promo_banner_carousel.dart
   *  (_bannerAspect). */
  promoBanner: 5 / 3,
  /** Offer banner (Promotions -> Offer Banners): the same carousel in compact
   *  mode (home_screen.dart _buildOfferBannersSection), still 5:3. */
  offerBanner: 5 / 3,
  /** Hero banner (/hero-banners): full-bleed home header in
   *  home/widgets/home_header_banner.dart, screen width x (status bar + 315),
   *  about 375 x 360 on the 375x812 design size. The customer website shows
   *  the same images at 1.85:1 (pages/user/Home.jsx), so it cuts top/bottom. */
  heroBanner: 375 / 360,
  /** Top banner (/top-banners): 340px-tall web home header
   *  (components/user/home/HomeHeader.jsx); the admin page asks for 800x680. */
  topBanner: 800 / 680,
  /** "Under 250" banner: full-width strip on the web Under250 page
   *  (h-[clamp(240px,40vw,520px)]); its shape varies with the screen, 16:9 is
   *  the middle of it. Not shown in the Flutter app. */
  under250Banner: 16 / 9,
  /** Dining page banner: full-width x 30-40vh hero on the web Dining page;
   *  varies with the screen, 16:9 as a middle ground. */
  diningBanner: 16 / 9,
  /** Profile photo shown as a round avatar (home_header_banner.dart, profile). */
  avatar: 1,
}

/** Long side, in px, of the saved image for each kind. */
export const IMAGE_OUTPUT_WIDTHS = {
  dish: 1000,
  category: 600,
  addon: 600,
  restaurantLogo: 600,
  restaurantCover: 1600,
  promoBanner: 1200,
  offerBanner: 1200,
  heroBanner: 1200,
  topBanner: 1200,
  under250Banner: 1600,
  diningBanner: 1600,
  avatar: 600,
}
