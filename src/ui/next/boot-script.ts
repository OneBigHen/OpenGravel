/**
 * The server draws the riding home, so a device that is planning hikes would see
 * the wrong one for a moment on every open. This marks the page before its first
 * paint (next.css hides the riding home while marked); `HomeReady` takes the
 * mark off once the right one is drawn.
 */
export const HOME_BOOT_SCRIPT = `try{if(location.pathname==="/"&&localStorage.getItem("og-activity-mode")==="hike"){document.documentElement.dataset.ogHikeBoot="";setTimeout(function(){delete document.documentElement.dataset.ogHikeBoot},6000)}}catch(e){}`;
