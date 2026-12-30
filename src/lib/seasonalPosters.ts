import type { SeasonalEventId } from './seasonalEvents.ts';
import newYearPoster from '../assets/images/poster_new_year_1798640048886.jpg';
import republicDayPoster from '../assets/images/poster_republic_day_1798640051422.jpg';
import independenceDayPoster from '../assets/images/poster_independence_day_1798640050606.jpg';
import makarSankrantiPoster from '../assets/images/poster_makar_sankranti_1798640050270.jpg';
import gandhiJayantiPoster from '../assets/images/poster_gandhi_jayanti_1798640051778.jpg';
import christmasPoster from '../assets/images/poster_christmas_1798640051855.jpg';

export const SEASONAL_POSTER_IMAGES: Record<SeasonalEventId, string> = {
  new_year: newYearPoster,
  republic_day: republicDayPoster,
  independence_day: independenceDayPoster,
  makar_sankranti: makarSankrantiPoster,
  gandhi_jayanti: gandhiJayantiPoster,
  christmas: christmasPoster,
};
