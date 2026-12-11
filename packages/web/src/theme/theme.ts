import { readAppearance } from "../live/appearance.js";
import { storageOf } from "../parts/browser-storage.js";
import { applyAppearance, lightScheme } from "./apply-appearance.js";

applyAppearance(document, readAppearance(storageOf()), window.matchMedia(lightScheme).matches);
