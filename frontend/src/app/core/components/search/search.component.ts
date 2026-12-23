import { Component, inject, Input, OnInit, signal } from '@angular/core';
import { ThemeService } from '../../services/theme.service';
import { AuthService } from '../../services/auth.service';
import { CommonModule } from '@angular/common';
import { UserFlyoutComponent } from '../user-flyout/user-flyout.component';
import { NotificationBellComponent } from '../notification-bell/notification-bell.component';
import { NotificationService } from '../../services/notification.service';

@Component({
  selector: 'app-search',
  standalone: true,
  imports: [CommonModule, UserFlyoutComponent, NotificationBellComponent],
  templateUrl: './search.component.html',
  styleUrl: './search.component.css',
})
export class SearchComponent implements OnInit {
  @Input() username = '';
  @Input() activeUsers: { userId: string; username: string; color?: string }[] = [];
  notifications = inject(NotificationService);
  theme = inject(ThemeService);
  userFlyoutOpen = false;
  avatarFailed = signal(false);

  ngOnInit(): void {
    if (this.auth.getAccessToken() && !this.auth.currentUser()) {
      this.auth.fetchProfile().subscribe({ error: () => {} });
    }
  }

  constructor(public auth: AuthService) {}

  toggleUserFlyout(): void {
    this.userFlyoutOpen = !this.userFlyoutOpen;
  }

  onLogout(): void {
    this.auth.logout();
  }
}
