import { Container, Row, Col, Card, Button } from 'react-bootstrap';
import { NavLink } from 'react-router-dom';
import { Activity, ArrowRight, CalendarCheck, Users } from 'lucide-react';
import '../../styles/features-section.css';

export default function FeaturesSection() {
  return (
    <section className="features-section py-5">
      <Container>
        <div className="text-center mb-5 features-header">
          <span className="features-badge">TẠI SAO CHỌN PHÒNG KHÁM CỦA CHÚNG TÔI</span>
          <h2 className="features-main-title mt-2">Trải Nghiệm Khám Chữa Bệnh Chuẩn Mực &amp; Toàn Diện</h2>
          <p className="features-subtitle text-muted mx-auto">
            Hệ thống y tế hiện đại với dịch vụ chu đáo, tiện lợi và luôn đặt quyền lợi của bệnh nhân làm trọng tâm.
          </p>
        </div>

        <Row className="g-4">
          <Col md={4}>
            <Card className="feature-card h-100 border-0">
              <Card.Body className="p-4 d-flex flex-column justify-content-between">
                <div>
                  <div className="feature-icon-wrapper tone-blue mb-4">
                    <CalendarCheck size={26} strokeWidth={1.85} aria-hidden="true" />
                  </div>
                  <h3 className="mb-3 feature-card__title">Chủ động chăm sóc sức khỏe</h3>
                  <p className="feature-card__desc text-muted">
                    Bạn có thể đặt hẹn trên web bất cứ lúc nào. Hãy chọn chuyên khoa, bác sĩ và giờ khám
                    phù hợp trước khi đến phòng khám.
                  </p>
                </div>
                <NavLink
                  to="/ai-assistant?prompt=T%C3%B4i%20mu%E1%BB%91n%20%C4%91%E1%BA%B7t%20l%E1%BB%8Bch%20kh%C3%A1m%20nhanh"
                  className="mt-4 text-decoration-none"
                >
                  <Button variant="outline-primary" className="feature-btn w-100">
                    <span>ĐĂNG KÝ NGAY</span>
                    <ArrowRight size={16} strokeWidth={2} className="btn-arrow" aria-hidden="true" />
                  </Button>
                </NavLink>
              </Card.Body>
            </Card>
          </Col>

          <Col md={4}>
            <Card className="feature-card h-100 border-0">
              <Card.Body className="p-4 d-flex flex-column justify-content-between">
                <div>
                  <div className="feature-icon-wrapper tone-teal mb-4">
                    <Users size={26} strokeWidth={1.85} aria-hidden="true" />
                  </div>
                  <h3 className="mb-3 feature-card__title">Đội ngũ Y, Bác sĩ uy tín</h3>
                  <p className="feature-card__desc text-muted">
                    Chúng tôi tự hào sở hữu đội ngũ bác sĩ giàu kinh nghiệm, có chuyên môn sâu trong từng lĩnh vực và 
                    luôn đặt sự an toàn của bệnh nhân lên hàng đầu. Sẵn sàng lắng nghe và đồng hành cùng bạn trong hành trình chăm sóc sức khỏe.
                  </p>
                </div>
                <NavLink
                  to="/ai-assistant?prompt=Cho%20t%C3%B4i%20xem%20danh%20s%C3%A1ch%20b%C3%A1c%20s%C4%A9%20%C4%91ang%20kh%C3%A1m"
                  className="mt-4 text-decoration-none"
                >
                  <Button variant="outline-primary" className="feature-btn w-100">
                    <span>CHUYÊN GIA - BÁC SĨ</span>
                    <ArrowRight size={16} strokeWidth={2} className="btn-arrow" aria-hidden="true" />
                  </Button>
                </NavLink>
              </Card.Body>
            </Card>
          </Col>

          <Col md={4}>
            <Card className="feature-card h-100 border-0">
              <Card.Body className="p-4 d-flex flex-column justify-content-between">
                <div>
                  <div className="feature-icon-wrapper tone-emerald mb-4">
                    <Activity size={26} strokeWidth={1.85} aria-hidden="true" />
                  </div>
                  <h3 className="mb-3 feature-card__title">Khám đúng chuyên khoa</h3>
                  <p className="feature-card__desc text-muted">
                    Hệ thống phòng khám cung cấp đầy đủ các chuyên khoa như Cơ Xương Khớp, Răng Hàm Mặt, Mắt giúp bạn 
                    dễ dàng lựa chọn dịch vụ phù hợp với nhu cầu bản thân, đảm bảo hiệu quả và sự an tâm tuyệt đối.
                  </p>
                </div>
                <NavLink
                  to={`/ai-assistant?prompt=${encodeURIComponent('Phòng khám hiện có những chuyên khoa nào?')}`}
                  className="mt-4 text-decoration-none"
                >
                  <Button variant="outline-primary" className="feature-btn w-100">
                    <span>CHUYÊN KHOA</span>
                    <ArrowRight size={16} strokeWidth={2} className="btn-arrow" aria-hidden="true" />
                  </Button>
                </NavLink>
              </Card.Body>
            </Card>
          </Col>
        </Row>
      </Container>
    </section>
  );
}

