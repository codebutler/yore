// Public facade for the same location state used by the renderer's Gecko adapter.
export {
  classifyLocationChange,
  classifyLocationSample,
  createPollState,
  EVAL_LOCATION,
  EVAL_TITLE,
  noteLoadSettled,
  noteLoadStarted,
  noteTitle,
  type LocationChangeKind,
  type PollState,
} from "../../platform/vendors/gecko-poller.ts";
