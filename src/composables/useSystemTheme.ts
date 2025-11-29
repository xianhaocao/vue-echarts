import { ref, watch, onMounted, onBeforeUnmount } from 'vue';

export type SystemTheme = 'light' | 'dark' | 'auto';

/**
 * Composable to detect system theme preference and provide reactive theme value.
 * @param initialTheme - Initial theme to use (defaults to 'auto')
 * @param storageKey - Storage key to save user preference (optional)
 * @returns Reactive theme value and a function to set the theme
 */
export function useSystemTheme(
  initialTheme: SystemTheme = 'auto',
  storageKey?: string
) {
  // Load saved theme from storage if available
  const savedTheme = storageKey ? localStorage.getItem(storageKey) as SystemTheme | null : null;
  const theme = ref<SystemTheme>(savedTheme || initialTheme);

  // Current detected system theme
  const systemTheme = ref<'light' | 'dark'>(
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light'
  );

  // Watch for system theme changes
  const mediaQuery = typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)');

  const handleSystemThemeChange = (e: MediaQueryListEvent) => {
    systemTheme.value = e.matches ? 'dark' : 'light';
  };

  // Determine the actual theme to use
  const actualTheme = ref<'light' | 'dark'>(
    theme.value === 'auto' ? systemTheme.value : theme.value
  );

  // Watch for theme changes
  watch(theme, (newTheme) => {
    if (newTheme === 'auto') {
      actualTheme.value = systemTheme.value;
    } else {
      actualTheme.value = newTheme;
    }
    // Save to storage if key is provided
    if (storageKey) {
      localStorage.setItem(storageKey, newTheme);
    }
  }, { immediate: true });

  // Watch for system theme changes
  watch(systemTheme, (newSystemTheme) => {
    if (theme.value === 'auto') {
      actualTheme.value = newSystemTheme;
    }
  });

  // Add event listener for system theme changes
  onMounted(() => {
    if (mediaQuery) {
      mediaQuery.addEventListener('change', handleSystemThemeChange);
    }
  });

  // Remove event listener
  onBeforeUnmount(() => {
    if (mediaQuery) {
      mediaQuery.removeEventListener('change', handleSystemThemeChange);
    }
  });

  // Function to set the theme
  const setTheme = (newTheme: SystemTheme) => {
    theme.value = newTheme;
  };

  return {
    theme,
    actualTheme,
    setTheme
  };
}
