/* Optional left-sidebar logo. Paste your public HTTP(S) image URL below.
   Example: window.TB_BRAND_LOGO_URL = "https://your-domain.com/logo.png";
   Leave empty to keep the built-in SVG logo. */
window.TB_BRAND_LOGO_URL = window.TB_BRAND_LOGO_URL || "";
document.addEventListener("DOMContentLoaded", () => {
  const url = String(window.TB_BRAND_LOGO_URL || "").trim();
  const host = document.querySelector(".brand .brand-icon");
  if (!host || !/^https?:\/\//i.test(url)) return;
  const img = document.createElement("img");
  img.src = url; img.alt = "Company logo"; img.loading = "eager";
  img.style.cssText = "width:100%;height:100%;object-fit:contain;border-radius:8px";
  img.onerror = () => { img.remove(); };
  host.replaceChildren(img);
});
