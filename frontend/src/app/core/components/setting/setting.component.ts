import { Component, OnInit, inject, effect, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { SidebarComponent } from '../sidebar/sidebar.component';
import { SearchComponent } from '../search/search.component';
import { AuthService } from '../../services/auth.service';
import { PreferencesTabComponent } from '../preferences-tab/preferences-tab.component';
import { UsageTabComponent } from '../usage-tab/usage-tab.component';
import { GithubAccessTabComponent } from '../github-access-tab/github-access-tab.component';

type SettingsTab = 'profile' | 'github' | 'preferences' | 'usage';

@Component({
  selector: 'app-settings',
  standalone: true,
    imports: [CommonModule, FormsModule, SidebarComponent, SearchComponent, PreferencesTabComponent, UsageTabComponent, GithubAccessTabComponent],
  templateUrl: './setting.component.html',
  styleUrl: './setting.component.css',
})
export class SettingsComponent implements OnInit {
  private auth = inject(AuthService);
  private cdr = inject(ChangeDetectorRef);

  emailError = '';
  private readonly emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  activeTab: SettingsTab = 'profile';
  saving = false;
  saveStatus: 'idle' | 'success' | 'error' = 'idle';
  saveError = '';

  profile = {
    fullName: '',
    username: '',
    email: '',
    avatar: '',
    githubConnected: false,
    githubHandle: '',
  };

  tabs = [
    { id: 'profile' as SettingsTab, label: 'Profile', icon: 'user' },
    { id: 'github' as SettingsTab, label: 'GitHub access', icon: 'lock' },
    { id: 'preferences' as SettingsTab, label: 'Preferences', icon: 'sliders' },
    { id: 'usage' as SettingsTab, label: 'Usage & Limits', icon: 'bar-chart' },
  ];

  constructor() {
    effect(() => {
      const user = this.auth.currentUser();
      if (user) {
        this.profile.fullName = user.name ?? '';
        this.profile.username = user.username ?? user.github_login ?? '';
        this.profile.email = user.email ?? '';
        this.profile.avatar = user.avatar_url ?? '';
        this.profile.githubConnected = !!user.github_id || !!user.github_login;
        this.profile.githubHandle = user.github_login || this.profile.username;
      } else {
        this.profile.fullName = '';
        this.profile.username = '';
        this.profile.email = '';
        this.profile.avatar = '';
        this.profile.githubConnected = false;
        this.profile.githubHandle = '';
      }
      this.cdr.markForCheck();
    });
  }

  ngOnInit() {
    if (this.auth.githubVisit()) this.activeTab = 'github';
    if (!this.auth.currentUser() && this.auth.isAuthenticated()) {
      this.auth.fetchProfile().subscribe({
        error: () => console.warn('Failed to load user profile'),
      });
    }
  }

  setTab(tab: SettingsTab) {
    this.activeTab = tab;
  }

  onSave() {
    const email = this.profile.email.trim();

    // 1. Validate email before calling the API
    if (!this.emailPattern.test(email)) {
      this.emailError = 'Please enter a valid email address (e.g. name@example.com).';
      return;
    }
    this.emailError = '';

    this.saving = true;
    this.saveStatus = 'idle';

    this.auth
      .updateProfile({
        name: this.profile.fullName,
        username: this.profile.username,
        email,
      })
      .subscribe({
        next: () => {
          this.saving = false;
          this.saveStatus = 'success';
          this.cdr.markForCheck(); // redraw: button back to "Save Changes"
          setTimeout(() => {
            this.saveStatus = 'idle';
            this.cdr.markForCheck();
          }, 3000);
        },
        error: (err) => {
          this.saving = false;
          this.saveStatus = 'error';
          this.saveError = err?.error?.message || 'Failed to save changes.';
          this.cdr.markForCheck();
        },
      });
  }

  onCancel() {
    const user = this.auth.currentUser();
    if (user) {
      this.profile.fullName = user.name || '';
      this.profile.username = user.username || '';
      this.profile.email = user.email || '';
      this.profile.avatar = user.avatar_url || '';
    }
  }
}
