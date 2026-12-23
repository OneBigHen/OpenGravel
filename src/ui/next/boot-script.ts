import { UI_LAYOUT_STORAGE_KEY } from "@/application/persistence/local-data-keys";

/**
 * The server draws the `next` look, so a device that keeps the old one, or that
 * is planning hikes, would see the wrong home for a moment on every open. This
 * marks the page before its first paint (next.css hides the new look while
 * marked); `UiLayoutReady` takes the mark off once the right one is drawn. The
 * ride screen is never hidden: a rider in motion needs it more than its look.
 */
export const UI_LAYOUT_BOOT_SCRIPT = `try{var u=new URLSearchParams(location.search).get("ui");if(u!=="next"&&u!=="classic")u=localStorage.getItem(${JSON.stringify(UI_LAYOUT_STORAGE_KEY)});if((u==="classic"&&location.pathname!=="/ride")||(location.pathname==="/"&&localStorage.getItem("og-activity-mode")==="hike")){document.documentElement.dataset.ogClassicBoot="";setTimeout(function(){delete document.documentElement.dataset.ogClassicBoot},6000)}}catch(e){}`;
