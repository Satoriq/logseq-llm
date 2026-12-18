import { DOM_ATTRIBUTE, setAttributes } from '../../shared/dom/element.ts';
import { tabElementId, tabPanelId } from './tab-strip-constants.ts';

/** Links the mounted chat panel to the tab that controls it. */
export function linkTabPanel(panel: HTMLElement, tabId: string): void {
  const panelElement = panel;
  panelElement.id = tabPanelId(tabId);
  setAttributes(panelElement, {
    [DOM_ATTRIBUTE.role]: 'tabpanel',
    [DOM_ATTRIBUTE.ariaLabelledBy]: tabElementId(tabId),
  });
}
