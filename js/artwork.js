import { HERO_PRELOAD_LEAD_MS } from "./constants.js";

let transitionResetFrame = 0;

export function runWithoutTransitions(callback) {
  const root = document.documentElement;
  root.classList.remove("accent-ready");
  callback();
  void root.offsetWidth;

  window.cancelAnimationFrame(transitionResetFrame);
  transitionResetFrame = window.requestAnimationFrame(() => {
    transitionResetFrame = window.requestAnimationFrame(() => {
      transitionResetFrame = 0;
      root.classList.add("accent-ready");
    });
  });
}

function scheduleEnableImageTransitions(firstImage, secondImage) {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      firstImage.classList.add("can-transition");
      secondImage.classList.add("can-transition");
    });
  });
}

function snapImageSwap(incomingImage, outgoingImage) {
  incomingImage.classList.remove("can-transition");
  outgoingImage.classList.remove("can-transition");
  incomingImage.classList.add("is-visible");
  outgoingImage.classList.remove("is-visible");
  void incomingImage.offsetWidth;
  scheduleEnableImageTransitions(incomingImage, outgoingImage);
}

function cancelImageLoad(image) {
  image._loadAbort?.abort();
  image._loadAbort = null;
  image._loadPromise = null;
}

function resetImageOnError(event) {
  const image = event.currentTarget;
  delete image.dataset.source;
  image.classList.remove("is-visible");
}

function promoteHeroImage(incomingImage, outgoingImage) {
  outgoingImage.fetchPriority = "low";
  incomingImage.fetchPriority = "high";
  incomingImage.loading = "eager";
  incomingImage.decoding = "auto";
}

function replaceArtworkImage(artworkState, targetImage, suffix, map, { promote = false } = {}) {
  const isCurrentSlot = targetImage === artworkState.currentImage;
  const oldPicture = targetImage.parentElement;
  const { picture, image } = createPicture({
    ariaHidden: oldPicture.getAttribute("aria-hidden") === "true",
    className: targetImage.className,
    fetchPriority: promote ? "high" : (targetImage.getAttribute("fetchpriority") || undefined),
    loading: promote ? "eager" : (targetImage.getAttribute("loading") || undefined),
    decoding: promote ? "auto" : (targetImage.getAttribute("decoding") || undefined),
    onError: resetImageOnError,
  });
  setHeroImageSource(image, map, suffix);
  oldPicture.replaceWith(picture);
  if (isCurrentSlot) artworkState.currentImage = image;
  else artworkState.nextImage = image;
  return image;
}

export function createArtworkState(currentImage, nextImage) {
  return {
    currentImage,
    nextImage,
    activeImage: currentImage,
    request: 0,
  };
}

export function setHeroImageSource(image, map, suffix = "") {
  const basePath = `./assets/maps/${map.id}${suffix}`;
  image.previousElementSibling.srcset = `${basePath}.jxl`;
  image.dataset.source = map.id;
  image.src = `${basePath}.webp`;
}

export function loadAndDecodeHeroImage(image, map, suffix = "") {
  if (image.dataset.source === map.id && image._loadPromise) {
    return image._loadPromise;
  }

  cancelImageLoad(image);
  const controller = new AbortController();
  image._loadAbort = controller;

  const loaded = new Promise((resolve, reject) => {
    image.addEventListener("load", resolve, { once: true, signal: controller.signal });
    image.addEventListener("error", reject, { once: true, signal: controller.signal });
  });
  const promise = loaded
    .then(() => image.decode().catch(() => {}))
    .finally(() => {
      if (image._loadAbort === controller) {
        image._loadAbort = null;
        image._loadPromise = null;
      }
    });
  image._loadPromise = promise;
  setHeroImageSource(image, map, suffix);
  return promise;
}

export function updateArtwork(
  artworkState,
  map,
  { suffix = "", instant = false, initialFetchPriority = null, isInitial = false, isCurrent },
) {
  const { currentImage, nextImage } = artworkState;

  if (isInitial) {
    if (initialFetchPriority) {
      currentImage.fetchPriority = initialFetchPriority;
      if (initialFetchPriority === "high") {
        currentImage.loading = "eager";
        currentImage.decoding = "auto";
      }
    }
    setHeroImageSource(currentImage, map, suffix);
    currentImage.classList.add("is-visible");
    scheduleEnableImageTransitions(currentImage, nextImage);
    return;
  }

  if (instant && artworkState.activeImage.dataset.source === map.id) {
    const otherImage = artworkState.activeImage === currentImage ? nextImage : currentImage;
    artworkState.request += 1;
    artworkState.activeImage.classList.add("is-visible");
    otherImage.classList.remove("is-visible");
    return;
  }

  const incomingImage = artworkState.activeImage === currentImage ? nextImage : currentImage;
  const isAlreadyLoaded = incomingImage.dataset.source === map.id
    && incomingImage.complete
    && incomingImage.naturalWidth > 0;
  const request = ++artworkState.request;

  if (instant) {
    const outgoingImage = artworkState.activeImage;
    const shouldPromote = initialFetchPriority === "high";
    if (isAlreadyLoaded) {
      if (shouldPromote) promoteHeroImage(incomingImage, outgoingImage);
      snapImageSwap(incomingImage, outgoingImage);
      artworkState.activeImage = incomingImage;
      return;
    }

    let nextActive = incomingImage;
    if (incomingImage.dataset.source !== map.id) {
      cancelImageLoad(incomingImage);
      if (incomingImage.dataset.source || incomingImage.currentSrc) {
        if (shouldPromote) outgoingImage.fetchPriority = "low";
        nextActive = replaceArtworkImage(artworkState, incomingImage, suffix, map, {
          promote: shouldPromote,
        });
      } else {
        if (shouldPromote) promoteHeroImage(incomingImage, outgoingImage);
        setHeroImageSource(incomingImage, map, suffix);
      }
    } else if (shouldPromote) {
      promoteHeroImage(incomingImage, outgoingImage);
    }
    snapImageSwap(nextActive, outgoingImage);
    artworkState.activeImage = nextActive;
    return;
  }

  const imageReady = isAlreadyLoaded
    ? incomingImage.decode().catch(() => {})
    : loadAndDecodeHeroImage(incomingImage, map, suffix);
  imageReady.then(() => {
    if (request !== artworkState.request || !isCurrent()) return;
    if (initialFetchPriority === "high") {
      promoteHeroImage(incomingImage, artworkState.activeImage);
    }
    incomingImage.classList.add("is-visible");
    artworkState.activeImage.classList.remove("is-visible");
    artworkState.activeImage = incomingImage;
  }).catch(() => {});
}

export function syncArtworkAndPreload(
  artworkState,
  currentMap,
  nextMap,
  {
    mapChanged = false,
    suffix = "",
    instant = false,
    initialFetchPriority = null,
    isInitial = false,
    isCurrent,
    remainingMs = Infinity,
    canPreload = false,
  },
) {
  if (mapChanged || (instant && artworkState.activeImage.dataset.source !== currentMap.id)) {
    updateArtwork(artworkState, currentMap, {
      suffix,
      instant: mapChanged ? instant : true,
      initialFetchPriority,
      isInitial: mapChanged && isInitial,
      isCurrent,
    });
  }

  if (
    canPreload &&
    remainingMs <= HERO_PRELOAD_LEAD_MS &&
    artworkState.activeImage.dataset.source === currentMap.id
  ) {
    const { currentImage, nextImage } = artworkState;
    const inactiveImage = artworkState.activeImage === currentImage ? nextImage : currentImage;
    if (inactiveImage.dataset.source !== nextMap.id) {
      void loadAndDecodeHeroImage(inactiveImage, nextMap, suffix).catch(() => {});
    }
  }
}

export function createPicture({
  ariaHidden = false,
  className = "",
  fetchPriority,
  loading,
  decoding,
  srcset,
  src,
  onError,
  errorOnce = false,
} = {}) {
  const picture = document.createElement("picture");
  if (ariaHidden) picture.setAttribute("aria-hidden", "true");
  const source = document.createElement("source");
  source.type = "image/jxl";
  if (srcset) source.srcset = srcset;
  const image = document.createElement("img");
  if (className) image.className = className;
  image.alt = "";
  if (fetchPriority) image.fetchPriority = fetchPriority;
  if (loading) image.loading = loading;
  if (decoding) image.decoding = decoding;
  if (onError) image.addEventListener("error", onError, errorOnce ? { once: true } : undefined);
  if (src) image.src = src;
  picture.append(source, image);
  return { picture, image };
}

export function createHeroPicture(fetchPriority) {
  return createPicture({
    ariaHidden: true,
    className: "hero-image",
    fetchPriority,
    decoding: "auto",
    onError: resetImageOnError,
  }).picture;
}

export function createOverviewThumbPicture() {
  return createPicture({
    decoding: "async",
    onError: resetImageOnError,
  });
}
