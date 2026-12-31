import { Container } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { ArrowRight, Sparkles } from 'lucide-react';
import Banner from '../../components/home/Banner';
import About from '../../components/about/About';
import AwardsPartnersSection from '../../components/about/AwardsPartnersSection';
import FeaturesSection from '../../components/home/FeaturesSection';
import DifferenceSection from '../../components/home/DifferenceSection';
import ServicesSection from '../../components/home/ServicesSection';
import DoctorsSection from '../../components/home/DoctorsSection';
import FeedbackSection from '../../components/home/FeedbackSection';
import VouchersSection from '../../components/home/VouchersSection';
import UpcomingEvents from '../../components/home/UpcomingEvents';
import NewsSection from '../../components/home/NewsSection';

export default function Home() {
  return (
    <>
      <Banner />

      {/* Primary AI-First CTA Banner leading directly to Trợ lý AI */}
      <section className="py-4 home-ai-cta-section" aria-label="Đặt khám nhanh với Trợ lý AI">
        <Container>
          <div className="home-ai-cta-card p-4 rounded-4 bg-white border shadow-sm d-flex flex-column flex-lg-row align-items-start align-items-lg-center justify-content-between gap-3">
            <div>
              <span className="home-ai-cta-badge d-inline-flex align-items-center gap-1 fw-semibold mb-2 px-3 py-1 rounded-pill">
                <Sparkles size={14} strokeWidth={2} aria-hidden="true" />
                <span>Trải nghiệm Đặt khám AI-First</span>
              </span>
              <h1 className="h4 fw-bold mb-1">
                Tư vấn triệu chứng, chọn bác sĩ, đặt lịch khám &amp; xuất PDF bệnh án chỉ trong 1 khung chat
              </h1>
              <p className="text-muted mb-0 small">
                Không cần đi qua nhiều bước biểu mẫu phức tạp. Trợ lý AI Nano Clinic kết nối trực tiếp lịch trực thời gian thực của bác sĩ và xác nhận an toàn trước khi đặt chỗ.
              </p>
            </div>
            <div className="d-flex flex-wrap gap-2 flex-shrink-0">
              <Link
                to="/ai-assistant"
                className="btn btn-primary fw-semibold px-4 py-2 rounded-3 shadow-sm d-inline-flex align-items-center gap-2"
              >
                <Sparkles size={16} strokeWidth={2} aria-hidden="true" />
                <span>Mở Trợ lý AI &amp; Đặt khám ngay</span>
                <ArrowRight size={16} strokeWidth={2} aria-hidden="true" />
              </Link>
            </div>
          </div>
        </Container>
      </section>

      {/* Merged Clinic Introduction & Facilities (from About) */}
      <div id="gioi-thieu">
        <About compact />
      </div>

      <FeaturesSection />
      <DifferenceSection />
      <ServicesSection />
      <DoctorsSection />
      <VouchersSection />
      <FeedbackSection />
      <UpcomingEvents />
      <AwardsPartnersSection />
      <NewsSection />
    </>
  );
}
