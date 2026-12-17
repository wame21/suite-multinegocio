/** Rutas que se abren sin sesión: el login, el menú del comensal (`/m/…`), el catálogo público (`/c/…`) y la carta (`/carta/…`). */
export const isPublicPath = (pathname: string) =>
  pathname === "/login" || pathname === "/m" || pathname.startsWith("/m/") || pathname === "/c" || pathname.startsWith("/c/") ||
  pathname === "/carta" || pathname.startsWith("/carta/");
