import { UI_LAYOUT_STORAGE_KEY } from "@/application/persistence/local-data-keys";

/**
 * The server draws `classic`, so a device on the new home would see the old one
 * for a moment on every open. This marks the page before its first paint
 * (next.css and library.css hide the old page while marked); the app removes the mark as
 * soon as it has drawn the right one.
 */
export const UI_LAYOUT_BOOT_SCRIPT = `try{var u=new URLSearchParams(location.search).get("ui")||localStorage.getItem(${JSON.stringify(UI_LAYOUT_STORAGE_KEY)});if(/^\\/(explore(\\/[^\\/]+)?\\/?|rides\\/?|share\\/[^\\/]+)?$/.test(location.pathname)&&u==="next"){document.documentElement.dataset.ogNextBoot="";setTimeout(function(){delete document.documentElement.dataset.ogNextBoot},6000)}}catch(e){}`;
