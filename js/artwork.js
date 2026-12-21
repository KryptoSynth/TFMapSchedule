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
}

export function setHeroImageSource(image, map, suffix = "") {
  const basePath = `./assets/maps/${map.id}${suffix}`;
  image.previousElementSibling.srcset = `${basePath}.jxl`;
  image.dataset.source = map.id;
  image.src = `${basePath}.webp`;
}

export function loadAndDecodeHeroImage(image, map, suffix = "") {
  image._loadAbort?.abort();
  const controller = new AbortController();
  image._loadAbort = controller;

  const loaded = new Promise((resolve, reject) => {
    image.addEventListener("load", resolve, { once: true, signal: controller.signal });
    image.addEventListener("error", reject, { once: true, signal: controller.signal });
  });
  setHeroImageSource(image, map, suffix);
  return loaded.then(() => image.decode().catch(() => {}));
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
    }
    setHeroImageSource(currentImage, map, suffix);
    currentImage.classList.add("is-visible");
    scheduleEnableImageTransitions(currentImage, nextImage);
    return;
  }

  if (instant && artworkState.activeImage.dataset.source === map.id) {
    const otherImage = artworkState.activeImage === currentImage ? nextImage : currentImage;
    cancelImageLoad(otherImage);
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
    cancelImageLoad(artworkState.activeImage);
    cancelImageLoad(incomingImage);
    if (isAlreadyLoaded) {
      incomingImage.classList.add("is-visible");
      artworkState.activeImage.classList.remove("is-visible");
      artworkState.activeImage = incomingImage;
      return;
    }

    currentImage.classList.remove("is-visible");
    nextImage.classList.remove("is-visible");
    loadAndDecodeHeroImage(incomingImage, map, suffix).then(() => {
      if (request !== artworkState.request || !isCurrent()) return;
      snapImageSwap(incomingImage, artworkState.activeImage);
      artworkState.activeImage = incomingImage;
    }).catch(() => {});
    return;
  }

  const imageReady = isAlreadyLoaded
    ? incomingImage.decode().catch(() => {})
    : loadAndDecodeHeroImage(incomingImage, map, suffix);
  imageReady.then(() => {
    if (request !== artworkState.request || !isCurrent()) return;
    incomingImage.classList.add("is-visible");
    artworkState.activeImage.classList.remove("is-visible");
    artworkState.activeImage = incomingImage;
  }).catch(() => {});
}

export function createHeroPicture(fetchPriority) {
  const picture = document.createElement("picture");
  picture.setAttribute("aria-hidden", "true");
  const source = document.createElement("source");
  source.type = "image/jxl";
  const image = document.createElement("img");
  image.className = "hero-image";
  image.alt = "";
  image.fetchPriority = fetchPriority;
  if (fetchPriority === "high") {
    image.loading = "eager";
    image.decoding = "sync";
  }
  picture.append(source, image);
  return picture;
}

export function createOverviewThumbPicture() {
  const picture = document.createElement("picture");
  const jxlSource = document.createElement("source");
  jxlSource.type = "image/jxl";
  const image = document.createElement("img");
  image.alt = "";
  image.decoding = "async";
  image.addEventListener("error", () => {
    delete image.dataset.source;
    image.classList.remove("is-visible");
  });
  picture.append(jxlSource, image);
  return { picture, image };
}
