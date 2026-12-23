import { Component, inject } from '@angular/core';
import { NotificationService } from '../../services/notification.service';
import { ThemePreference, ThemeService } from '../../services/theme.service';

@Component({
  selector: 'app-preferences-tab.component',
  imports: [],
  templateUrl: './preferences-tab.component.html',
  styleUrl: './preferences-tab.component.css',
})
export class PreferencesTabComponent {
  theme = inject(ThemeService);
  notifications = inject(NotificationService);

  themes: { id: ThemePreference; label: string }[] = [
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
    { id: 'system', label: 'System' }
  ];
}
