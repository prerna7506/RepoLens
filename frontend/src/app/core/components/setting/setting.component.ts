import { Component, OnInit, inject, effect, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { SidebarComponent } from '../sidebar/sidebar.component';
import { SearchComponent } from '../search/search.component';
import { AuthService } from '../../services/auth.service';
import { PreferencesTabComponent } from '../preferences-tab/preferences-tab.component';
import { UsageTabComponent } from '../usage-tab/usage-tab.component';

type SettingsTab = 'profile' | 'preferences' | 'usage';

@Component({
  selector: 'app-settings',
  standalone: true,
  imports: [CommonModule, FormsModule, SidebarComponent, SearchComponent, PreferencesTabComponent, UsageTabComponent],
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

  openaiKey = 'sk-••••••••••••••••••••••••••••••';
  openaiKeyVisible = false;
  webhookSecret = 'whsec_8f92a4b...';

  tabs = [
    { id: 'profile' as SettingsTab, label: 'Profile', icon: 'user' },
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

  toggleKeyVisibility() {
    this.openaiKeyVisible = !this.openaiKeyVisible;
  }

  rotateKey() {
    if (confirm('Rotate the OpenAI API key?')) {
      this.openaiKey = 'sk-••••••••••••••••••••••••••••••';
    }
  }

  copyWebhook() {
    navigator.clipboard.writeText(this.webhookSecret);
    alert('Copied to clipboard');
  }

  regenerateWebhook() {
    if (confirm('Regenerate GitHub webhook secret?')) {
      this.webhookSecret = 'whsec_' + Math.random().toString(36).substring(2, 10) + '...';
    }
  }

  disconnectGithub() {
    if (confirm('Disconnect GitHub account?')) {
      this.profile.githubConnected = false;
      this.profile.githubHandle = '';
    }
  }
  onAvatarUpload(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = () => {
        this.profile.avatar = reader.result as string;
      };
      reader.readAsDataURL(file);
    }
  }
}
