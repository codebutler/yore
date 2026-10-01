import { property } from "../../bus.ts";
export const TOPIC_SCREENSAVER_ACTIVE = "yore.screensaver.active";
export const screensaverActive = property(TOPIC_SCREENSAVER_ACTIVE, false);
