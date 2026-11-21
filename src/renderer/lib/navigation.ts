import { createContext, useContext } from 'react';
import { navigationPages, type NavigationPage } from '../../contracts/navigation';

// The LAN wall is independent of desktop sidebar preferences.
export const NavigationContext = createContext<readonly NavigationPage[]>(navigationPages);
export function usePageEnabled(page: NavigationPage) {
  return useContext(NavigationContext).includes(page);
}
