import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PreferencesTabComponent } from './preferences-tab.component';

describe('PreferencesTabComponent', () => {
  let component: PreferencesTabComponent;
  let fixture: ComponentFixture<PreferencesTabComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PreferencesTabComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(PreferencesTabComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
