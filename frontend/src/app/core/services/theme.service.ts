import { Injectable, PLATFORM_ID, DOCUMENT, computed, effect, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';

export type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  private doc = inject(DOCUMENT);
  private isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private systemTheme = signal<Theme>('dark');

  // What the user chose
  readonly preference = signal<ThemePreference>(this.savedPreference());

  // What is shown
  readonly theme = computed<Theme>(() => {
    const choice = this.preference();
    return choice === 'system' ? this.systemTheme() : choice;
  });

  constructor() {
    if (this.isBrowser) {
      const light = matchMedia('(prefers-color-scheme: light)');
      this.systemTheme.set(light.matches ? 'light' : 'dark');
      light.addEventListener('change', (e) => this.systemTheme.set(e.matches ? 'light' : 'dark'));
    }
    effect(() => {
      this.doc.documentElement.setAttribute('data-theme', this.theme());
      if (this.isBrowser) localStorage.setItem('theme', this.preference());
    });
  }

  toggle() {
    this.preference.set(this.theme() === 'dark' ? 'light' : 'dark');
  }

  private savedPreference(): ThemePreference {
    const saved = this.isBrowser ? localStorage.getItem('theme') : null;
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  }
}