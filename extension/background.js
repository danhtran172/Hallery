/*
 * Hallery Clipper's background worker: opens the side panel (toolbar button, Alt+Shift+S,
 * right-click menu) and hands right-click picks to it. The panel does the actual work.
 */

const MENU = {
  page: "hallery-page",
  image: "hallery-image",
  selection: "hallery-selection",
  link: "hallery-link",
};

function setup() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU.page, title: "Lưu trang này vào Hallery", contexts: ["page"] });
    chrome.contextMenus.create({ id: MENU.image, title: "Thêm ảnh này vào Hallery", contexts: ["image"] });
    chrome.contextMenus.create({ id: MENU.selection, title: "Lưu đoạn đang chọn vào Hallery", contexts: ["selection"] });
    chrome.contextMenus.create({ id: MENU.link, title: "Lưu link này vào Hallery", contexts: ["link"] });
  });
}

chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);

/**
 * The panel may not be open yet, so the pick waits in session storage; the panel takes it
 * when it starts, or at once through the change event when it is already open.
 */
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  // Opening must happen inside the click's user gesture, before anything is awaited.
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => undefined);
  const pending = {
    at: Date.now(),
    tabId: tab.id,
    kind:
      info.menuItemId === MENU.image
        ? "image"
        : info.menuItemId === MENU.selection
          ? "selection"
          : info.menuItemId === MENU.link
            ? "link"
            : "page",
    srcUrl: info.srcUrl ?? "",
    linkUrl: info.linkUrl ?? "",
    text: info.selectionText ?? "",
    pageUrl: info.pageUrl ?? tab.url ?? "",
  };
  chrome.storage.session.set({ pending });
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "open-clipper" && tab?.id) chrome.sidePanel.open({ tabId: tab.id }).catch(() => undefined);
});
