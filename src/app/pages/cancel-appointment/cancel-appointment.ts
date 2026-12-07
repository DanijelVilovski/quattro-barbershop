import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { BookingService } from '../../core/services/booking.service';

/**
 * Landing page for the "Otkaži termin" link in the confirmation e-mail.
 * It only asks; the cancellation runs on the button click. E-mail security scanners
 * (e.g. Microsoft Defender) open links and run their JavaScript, but do not click.
 */
@Component({
  selector: 'app-cancel-appointment',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './cancel-appointment.html',
  styleUrl: './cancel-appointment.scss',
})
export class CancelAppointmentComponent {
  private booking = inject(BookingService);

  readonly token = inject(ActivatedRoute).snapshot.queryParamMap.get('token');
  state = signal<'confirm' | 'working' | 'done' | 'error'>(this.token ? 'confirm' : 'error');
  message = signal(this.token ? '' : 'Link za otkazivanje nije ispravan.');

  async cancel() {
    if (!this.token || this.state() === 'working') return;
    this.state.set('working');
    const result = await this.booking.cancelByToken(this.token);
    this.state.set(result.ok ? 'done' : 'error');
    this.message.set(result.message);
  }
}
