import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, Col, Container, Row, Spinner } from 'react-bootstrap';
import { ArrowUpRight, Calendar, ChevronDown, Newspaper, RefreshCw } from 'lucide-react';
import { fetchLatestNews, type News } from '../../api/news';
import '../../styles/news-section.css';

const PAGE_SIZE = 6;
const FETCH_LIMIT = 18;

export default function NewsSection() {
  const [news, setNews] = useState<News[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedSource, setSelectedSource] = useState<string>('ALL');
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [failedImages, setFailedImages] = useState<Record<number, boolean>>({});

  const loadNews = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const data = await fetchLatestNews(FETCH_LIMIT);
      setNews(data);
    } catch (err) {
      console.error('Error loading news:', err);
      setError('Không thể tải tin tức y tế lúc này. Vui lòng thử lại sau.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNews();
  }, [loadNews]);

  const sources = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of news) {
      const name = item.source?.name?.trim();
      if (name) {
        counts.set(name, (counts.get(name) || 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
  }, [news]);

  const filteredNews = useMemo(() => {
    if (selectedSource === 'ALL') return news;
    return news.filter((item) => item.source?.name?.trim() === selectedSource);
  }, [news, selectedSource]);

  const visibleNews = useMemo(
    () => filteredNews.slice(0, visibleCount),
    [filteredNews, visibleCount],
  );

  const remainingCount = Math.max(0, filteredNews.length - visibleNews.length);

  const handleSelectSource = (sourceName: string) => {
    setSelectedSource(sourceName);
    setVisibleCount(PAGE_SIZE);
  };

  const formatDate = (dateString?: string) => {
    if (!dateString) return '';
    try {
      const date = new Date(dateString);
      if (Number.isNaN(date.getTime())) return dateString;
      return date.toLocaleDateString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      });
    } catch {
      return dateString;
    }
  };

  const truncateText = (text: string, maxLength: number = 125) => {
    if (!text || text.length <= maxLength) return text;
    return `${text.substring(0, maxLength).trim()}…`;
  };

  return (
    <section className="news-section" aria-labelledby="news-section-heading">
      <Container>
        <div className="news-section__header text-center mb-4">
          <span className="news-badge">KIẾN THỨC &amp; ĐỜI SỐNG</span>
          <h2 id="news-section-heading" className="news-section__title mt-2">
            Tin Tức Y Tế &amp; Sức Khỏe
          </h2>
          <p className="news-section__subtitle">
            Cập nhật những kiến thức y khoa chuẩn xác, phương pháp phòng bệnh và thông tin hữu ích từ các nguồn y tế uy tín.
          </p>
        </div>

        {/* Source Filter Chips */}
        {!loading && sources.length >= 2 && (
          <div className="news-filter-bar mb-4" role="group" aria-label="Lọc tin tức theo nguồn">
            <button
              type="button"
              className={`news-filter-chip ${selectedSource === 'ALL' ? 'is-active' : ''}`}
              onClick={() => handleSelectSource('ALL')}
              aria-pressed={selectedSource === 'ALL'}
            >
              <span>Tất cả</span>
              <span className="news-filter-chip__count tabular-nums">{news.length}</span>
            </button>
            {sources.map((src) => (
              <button
                key={src.name}
                type="button"
                className={`news-filter-chip ${selectedSource === src.name ? 'is-active' : ''}`}
                onClick={() => handleSelectSource(src.name)}
                aria-pressed={selectedSource === src.name}
              >
                <span>{src.name}</span>
                <span className="news-filter-chip__count tabular-nums">{src.count}</span>
              </button>
            ))}
          </div>
        )}

        {loading ? (
          <div className="text-center py-5">
            <Spinner animation="border" role="status" variant="primary">
              <span className="visually-hidden">Đang tải tin tức...</span>
            </Spinner>
            <p className="text-muted mt-3 mb-0">Đang tải tin tức sức khỏe mới nhất...</p>
          </div>
        ) : error ? (
          <div className="news-empty-state text-center py-5">
            <p className="text-muted mb-3">{error}</p>
            <Button
              variant="outline-primary"
              size="sm"
              className="d-inline-flex align-items-center gap-2"
              onClick={() => void loadNews()}
            >
              <RefreshCw size={15} strokeWidth={2} aria-hidden="true" />
              <span>Thử tải lại</span>
            </Button>
          </div>
        ) : visibleNews.length === 0 ? (
          <div className="news-empty-state text-center py-5">
            <Newspaper size={32} strokeWidth={1.6} className="text-muted mb-2" aria-hidden="true" />
            <p className="text-muted mb-0">Hiện chưa có bài viết nào phù hợp.</p>
          </div>
        ) : (
          <>
            <Row className="g-4">
              {visibleNews.map((item) => {
                const rawImg = item.imageUrl || item.image;
                const showImage = Boolean(rawImg) && !failedImages[item.id];
                const bodyContent = (
                  <>
                    <div className="news-card__image-wrapper">
                      {showImage ? (
                        <img
                          src={rawImg}
                          alt={item.title}
                          className="news-card__image"
                          loading="lazy"
                          decoding="async"
                          onError={() =>
                            setFailedImages((prev) => ({
                              ...prev,
                              [item.id]: true,
                            }))
                          }
                        />
                      ) : (
                        <div className="news-card__image-fallback" aria-hidden="true">
                          <Newspaper size={32} strokeWidth={1.6} />
                          <span>{item.source?.name || 'Tin y tế Nano Clinic'}</span>
                        </div>
                      )}
                    </div>

                    <Card.Body className="news-card__body">
                      {item.source && (
                        <div className="news-card__source">
                          <span className="news-card__source-name">{item.source.name}</span>
                          {item.source.category && (
                            <span className="news-card__source-category"> • {item.source.category}</span>
                          )}
                        </div>
                      )}
                      <Card.Title as="h3" className="news-card__title">
                        {item.title}
                      </Card.Title>
                      {(item.description || item.summary) && (
                        <Card.Text className="news-card__description">
                          {truncateText(item.description || item.summary || '')}
                        </Card.Text>
                      )}
                      <div className="news-card__footer">
                        {item.pubDate ? (
                          <small className="news-card__date tabular-nums">
                            <Calendar size={13} strokeWidth={1.8} aria-hidden="true" />
                            <span>{formatDate(item.pubDate)}</span>
                          </small>
                        ) : (
                          <span />
                        )}
                        {item.link && (
                          <span className="news-card__read-more">
                            <span>Đọc thêm</span>
                            <ArrowUpRight size={15} strokeWidth={2} aria-hidden="true" />
                          </span>
                        )}
                      </div>
                    </Card.Body>
                  </>
                );

                return (
                  <Col key={item.id} md={6} lg={4} className="d-flex">
                    {item.link ? (
                      <a
                        href={item.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="news-card-link w-100"
                      >
                        <Card as="article" className="news-card news-card--clickable h-100">
                          {bodyContent}
                        </Card>
                      </a>
                    ) : (
                      <Card as="article" className="news-card h-100 w-100">
                        {bodyContent}
                      </Card>
                    )}
                  </Col>
                );
              })}
            </Row>

            {remainingCount > 0 && (
              <div className="text-center mt-4 pt-2">
                <Button
                  variant="outline-primary"
                  className="news-load-more-btn d-inline-flex align-items-center gap-2"
                  onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                >
                  <span>Xem thêm tin tức ({Math.min(remainingCount, PAGE_SIZE)} bài)</span>
                  <ChevronDown size={16} strokeWidth={2} aria-hidden="true" />
                </Button>
              </div>
            )}
          </>
        )}
      </Container>
    </section>
  );
}
