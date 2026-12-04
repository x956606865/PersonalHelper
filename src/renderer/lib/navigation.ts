import { createContext, useContext } from 'react';
import { navigationPages, type NavigationLayout, type NavigationPage } from '../../contracts/navigation';
import { workspaceTabs } from '../../contracts/project-groups';

// The LAN wall is independent of desktop sidebar preferences.
export const NavigationContext = createContext<NavigationLayout>({ workspace: { order: [...workspaceTabs], folded: [] }, enabled: [...navigationPages], order: [...navigationPages], folded: [] });
export function usePageEnabled(page: NavigationPage) {
  return useContext(NavigationContext).enabled.includes(page);
}
