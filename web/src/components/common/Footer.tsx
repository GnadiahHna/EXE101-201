import { Link } from 'react-router-dom';
import { Clock, Mail, MapPin, Phone } from 'lucide-react';
import logo from '../../assets/logo.png';
import '../../styles/footer.css';

export default function Footer() {
  const year = new Date().getFullYear();
  return (
    <footer className="footer" role="contentinfo" aria-label="Thông tin chân trang">
      <div className="footer-inner container">
        {/* Cột 1: Thương hiệu + địa chỉ */}
        <div className="footer-col footer-brand">
          <div className="brand-line">
            <img src={logo} alt="Nano Clinic" className="brand-logo" loading="lazy" />
            <span className="brand-name">Nano Clinic</span>
          </div>
          <ul className="contact-list">
            <li>
              <MapPin size={15} strokeWidth={2} className="footer-ico" aria-hidden="true" />
              <span>123 Đường Nguyễn Trãi, Quận 1, TP. Hồ Chí Minh</span>
            </li>
            <li>
              <Phone size={15} strokeWidth={2} className="footer-ico" aria-hidden="true" />
              <span>
                Hotline: <a href="tel:19006868" className="tabular-nums">1900 6868</a>
              </span>
            </li>
            <li>
              <Mail size={15} strokeWidth={2} className="footer-ico" aria-hidden="true" />
              <span>
                Email: <a href="mailto:lienhe@nanoclinic.vn">lienhe@nanoclinic.vn</a>
              </span>
            </li>
            <li>
              <Clock size={15} strokeWidth={2} className="footer-ico" aria-hidden="true" />
              <span className="tabular-nums">
                Giờ làm việc: Thứ 2 – Thứ 7 (07:30 – 20:00), Chủ Nhật (08:00 – 12:00)
              </span>
            </li>
          </ul>
        </div>

        {/* Cột 2: Dành cho bệnh nhân */}
        <nav className="footer-col" aria-label="Dành cho bệnh nhân">
          <h3 className="col-title">Dành cho bệnh nhân</h3>
          <ul className="link-list">
            <li>
              <Link
                to="/ai-assistant"
                state={{ autoPrompt: 'Hướng dẫn tôi cách đặt lịch khám nhanh tại phòng khám' }}
              >
                Hướng dẫn đặt lịch khám
              </Link>
            </li>
            <li>
              <Link
                to="/ai-assistant"
                state={{
                  autoPrompt:
                    'Cho tôi xem giờ mở cửa, địa chỉ, khung giá khám và quy định check-in/hủy lịch',
                }}
              >
                Câu hỏi thường gặp (FAQ)
              </Link>
            </li>
            <li>
              <Link
                to="/ai-assistant"
                state={{
                  autoPrompt:
                    'Cho tôi biết chính sách bảo mật hồ sơ y tế và xuất báo cáo PDF tại phòng khám',
                }}
              >
                Chính sách bảo mật
              </Link>
            </li>
            <li>
              <Link
                to="/ai-assistant"
                state={{
                  autoPrompt: 'Cho tôi xem quy định đặt lịch, đổi giờ và hủy lịch hẹn tại phòng khám',
                }}
              >
                Điều khoản sử dụng
              </Link>
            </li>
            <li>
              <Link to="/ai-assistant">Hỗ trợ trực tuyến (Trợ lý AI)</Link>
            </li>
          </ul>
        </nav>

        {/* Cột 3: Mạng xã hội */}
        <div className="footer-col">
          <h3 className="col-title">Mạng xã hội</h3>
          <ul className="social-list">
            <li>
              <a href="https://facebook.com" target="_blank" rel="noreferrer" aria-label="Facebook">
                <span className="social-ico" aria-hidden="true">f</span> Facebook
              </a>
            </li>
            <li>
              <a href="https://zalo.me" target="_blank" rel="noreferrer" aria-label="Zalo">
                <span className="social-ico" aria-hidden="true">Z</span> Zalo
              </a>
            </li>
          </ul>
        </div>
      </div>

      {/* Copyright */}
      <div className="copyright">
        Copyright © {year} Nano Clinic. All Rights Reserved.
      </div>
    </footer>
  );
}
