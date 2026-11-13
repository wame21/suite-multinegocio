/** Rutas que se abren sin sesión: el login, el menú del comensal (`/m/…`) y el catálogo público (`/c/…`). */
export const isPublicPath = (pathname: string) =>
  pathname === "/login" || pathname === "/m" || pathname.startsWith("/m/") || pathname === "/c" || pathname.startsWith("/c/");
