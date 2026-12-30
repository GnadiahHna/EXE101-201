import { useState } from 'react';
import { Carousel, Container } from 'react-bootstrap';
import { NavLink } from 'react-router-dom';
import { CalendarPlus, Info, Pause, Play, Stethoscope } from 'lucide-react';
import { carouselData } from '../../data/carouselData';
import '../../styles/banner.css';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export default function Banner() {
  const [isPaused, setIsPaused] = useState<boolean>(prefersReducedMotion);

  return (
    <>
      <section className="banner" aria-label="Banner nổi bật">
        <Carousel
          controls
          indicators
          pause="hover"
          interval={isPaused ? null : 5000}
          fade
          touch
          keyboard
        >
          {carouselData.map((s, i) => (
            <Carousel.Item key={s.src}>
              <img
                className="d-block w-100 banner-img"
                src={s.src}
                alt={s.alt}
                loading={i === 0 ? 'eager' : 'lazy'}
                decoding="async"
                fetchPriority={i === 0 ? 'high' : 'auto'}
              />
            </Carousel.Item>
          ))}
        </Carousel>

        {carouselData.length > 1 && (
          <button
            type="button"
            className="banner-pause-btn"
            onClick={() => setIsPaused((prev) => !prev)}
            aria-pressed={isPaused}
            aria-label={isPaused ? 'Tiếp tục trình chiếu banner' : 'Tạm dừng trình chiếu banner'}
            title={isPaused ? 'Tiếp tục trình chiếu' : 'Tạm dừng trình chiếu'}
          >
            {isPaused ? (
              <>
                <Play size={16} strokeWidth={2} aria-hidden="true" />
                <span className="banner-pause-btn__label">Phát</span>
              </>
            ) : (
              <>
                <Pause size={16} strokeWidth={2} aria-hidden="true" />
                <span className="banner-pause-btn__label">Tạm dừng</span>
              </>
            )}
          </button>
        )}
      </section>

      {/* Quick actions chồng lên cạnh dưới của banner */}
      <section className="quick-action" aria-label="Tác vụ nhanh">
        <Container className="quick-action__inner">
          <NavLink
            to="/ai-assistant?prompt=T%C3%B4i%20mu%E1%BB%91n%20%C4%91%E1%BA%B7t%20l%E1%BB%8Bch%20kh%C3%A1m%20nhanh"
            className="qa-btn qa-primary"
          >
            <CalendarPlus size={20} strokeWidth={2} className="qa-icon" aria-hidden="true" />
            <span>Trợ lý AI Đặt khám</span>
          </NavLink>
          <NavLink
            to="/ai-assistant?prompt=Cho%20t%C3%B4i%20xem%20danh%20s%C3%A1ch%20b%C3%A1c%20s%C4%A9%20v%C3%A0%20chuy%C3%AAn%20khoa"
            className="qa-btn qa-outline"
          >
            <Stethoscope size={20} strokeWidth={2} className="qa-icon" aria-hidden="true" />
            <span>Tra cứu Bác sĩ qua AI</span>
          </NavLink>
          <a href="#gioi-thieu" className="qa-btn qa-light">
            <Info size={20} strokeWidth={2} className="qa-icon" aria-hidden="true" />
            <span>Giới thiệu Phòng khám</span>
          </a>
        </Container>
      </section>
    </>
  );
}
