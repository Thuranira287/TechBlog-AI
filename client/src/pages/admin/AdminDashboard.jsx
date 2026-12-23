import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { blogAPI } from '../../api/client';
import {
  Plus, FileText, Folder, MessageSquare, Eye, Trash2,
  Users, CheckCircle, XCircle, MessageCircle, RefreshCw,
  Briefcase,
} from 'lucide-react';

const AdminDashboard = () => {
  const [stats, setStats] = useState({
    totalPosts: 0,
    totalCategories: 0,
    totalComments: 0,
    pendingComments: 0
  });
  const [recentPosts, setRecentPosts] = useState([]);
  const [recentComments, setRecentComments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [moderatingCommentId, setModeratingCommentId] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [page, setPage] = useState(1);
  const [error, setError] = useState(null);
  const [pendingArticles, setPendingArticles] = useState([]);
  const [pendingJobs, setPendingJobs] = useState([]);
  const [pendingArticleCount, setPendingArticleCount] = useState(0);
  const [pendingJobCount, setPendingJobCount] = useState(0);
  const [reviewQueuesLoading, setReviewQueuesLoading] = useState(false);
  const [reviewAction, setReviewAction] = useState(null);
  const [reviewError, setReviewError] = useState(null);


  const fetchDashboardData = useCallback(async (pageNum = 1) => {
    try {
      setLoading(true);
      setError(null);

      const response = await blogAPI.getAdminDashboard({
        page: pageNum,
        limit: 50
      });

      if (import.meta.env.DEV) {
        console.log('Dashboard Response:', response.data);
      }

      if (response.data) {
        setStats(response.data.stats || {
          totalPosts: 0,
          totalCategories: 0,
          totalComments: 0,
          pendingComments: 0
        });

        const postsData = response.data.posts || [];

        if (pageNum === 1) {
          setRecentPosts(postsData);
        } else {
          setRecentPosts(prev => {
            const existingIds = new Set(prev.map(post => post.id));
            const newPosts = postsData.filter(
              post => !existingIds.has(post.id)
            );

            return [...prev, ...newPosts];
          });
        }

        if (response.data.pagination) {
          setHasMore(
            pageNum < (response.data.pagination.totalPages || 0)
          );
        } else {
          setHasMore(postsData.length > 0);
        }
      }
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Error fetching dashboard data:', error);
      }

      setError({
        message: 'Failed to load dashboard data',
        details: error.message
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchRecentComments = useCallback(async () => {
    try {
      setCommentsLoading(true);

      const response = await blogAPI.getAdminComments();

      if (response.data) {
        setRecentComments(response.data.slice(0, 5));

        const pendingCount = response.data.filter(comment =>
          !comment.approved &&
          (!comment.status || comment.status === 'pending')
        ).length;

        setStats(prev => ({
          ...prev,
          pendingComments: pendingCount,
          totalComments: response.data.length
        }));
      }
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Error fetching comments:', error);
      }
    } finally {
      setCommentsLoading(false);
    }
  }, []);

  const fetchPendingReviewQueues = useCallback(async () => {
    try {
      setReviewQueuesLoading(true);
      setReviewError(null);

      const [articlesResult, jobsResult] = await Promise.allSettled([
        blogAPI.getPendingAIArticles(1, 20),
        blogAPI.getPendingDiscoveredJobs(1, 20),
      ]);

      let hasErrors = false;

      // ARTICLE REVIEW QUEUE
      if (articlesResult.status === 'fulfilled') {
        const data = articlesResult.value.data || {};
        const articles = Array.isArray(data.posts) ? data.posts : [];

        setPendingArticles(articles);

        setPendingArticleCount(
          Number(data.pagination?.totalPosts ?? articles.length)
        );
      } else {
        hasErrors = true;

        if (import.meta.env.DEV) {
          console.error(
            'Failed to load pending AI articles:',
            articlesResult.reason
          );
        }
      }

      // JOB REVIEW QUEUE
    if (jobsResult.status === 'fulfilled') {
      const data = jobsResult.value.data || {};
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];

      setPendingJobs(jobs);

      setPendingJobCount(
        Number(data.pagination?.total ?? jobs.length)
      );
    } else {
        hasErrors = true;

        if (import.meta.env.DEV) {
          console.error(
            'Failed to load pending discovered jobs:',
            jobsResult.reason
          );
        }
      }

      if (hasErrors) {
        setReviewError(
          'Some review queues could not be loaded. Previously loaded data has been retained.'
        );
      }
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Error loading review queues:', error);
      }

      setReviewError('Failed to load moderation queues.');
    } finally {
      setReviewQueuesLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboardData(page);
    fetchRecentComments();
    fetchPendingReviewQueues();
  }, [
    page,
    fetchDashboardData,
    fetchRecentComments,
    fetchPendingReviewQueues,
  ]);

  const loadMorePosts = () => {
    setPage((prev) => prev + 1);
  };

  const handleDeletePost = async (postId) => {
    if (!window.confirm('Are you sure you want to delete this post?')) return;
    try {
      setDeletingId(postId);
      await blogAPI.deleteAdminPost(postId);
      setRecentPosts((prev) => prev.filter((p) => p.id !== postId));
      setStats(prev => ({
        ...prev,
        totalPosts: prev.totalPosts - 1
      }));
    } catch (error) {
      console.error('Error deleting post:', error);
      alert('Failed to delete post: ' + error.message);
    } finally {
      setDeletingId(null);
    }
  };

  const handleApproveComment = async (commentId) => {
    try {
      setModeratingCommentId(commentId);
      await blogAPI.updateAdminComment(commentId,
        { approved: 1,
          status: 'approved'
         });

      // Update local state
      setRecentComments(prev =>
        prev.map(comment =>
          comment.id === commentId
            ? { ...comment, approved: 1, status: 'approved' }
            : comment
        )
      );

      // Update stats
      setStats(prev => ({
        ...prev,
        pendingComments: Math.max(0, prev.pendingComments - 1)
      }));

    } catch (error) {
      import.meta.env.DEV && console.error('Error approving comment:', error);
      alert('Failed to approve comment: ' + error.message);
    } finally {
      setModeratingCommentId(null);
    }
  };

  const handleRejectComment = async (commentId) => {
    try {
      setModeratingCommentId(commentId);
      await blogAPI.deleteAdminComment(commentId);
      setRecentComments(prev => prev.filter(comment => comment.id !== commentId));
      setStats(prev => ({
        ...prev,
        totalComments: Math.max(0, prev.totalComments - 1),
        pendingComments: Math.max(0, prev.pendingComments - 1)
      }));

    } catch (error) {
      import.meta.env.DEV && console.error('Error rejecting comment:', error);
      alert('Failed to reject comment: ' + error.message);
    } finally {
      setModeratingCommentId(null);
    }
  };

  const handleRefreshComments = () => {
    fetchRecentComments();
  };


  const handleReviewArticle = async (articleId, action) => {
    const actionLabel = action === 'approve' ? 'approve' : 'reject';

    if (!window.confirm(`Are you sure you want to ${actionLabel} this AI-generated article?`)) {
      return;
    }

    try {
      setReviewAction(`article-${articleId}`);

      if (action === 'approve') {
        await blogAPI.approveAIArticle(articleId);
      } else {
        await blogAPI.rejectAIArticle(articleId);
      }

      await fetchPendingReviewQueues();

      if (action === 'approve') {
        setStats(prev => ({
          ...prev,
          totalPosts: prev.totalPosts + 1,
        }));
      }
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error(`Failed to ${actionLabel} AI article:`, error);
      }

      alert(
        `Failed to ${actionLabel} article: ${
          error.response?.data?.error || error.message
        }`
      );
    } finally {
      setReviewAction(null);
    }
  };


  const handleReviewJob = async (jobId, action) => {
    const actionLabel = action === 'approve' ? 'approve' : 'reject';

    if (!window.confirm(`Are you sure you want to ${actionLabel} this discovered job?`)) {
      return;
    }

    try {
      setReviewAction(`job-${jobId}`);

      if (action === 'approve') {
        await blogAPI.approveDiscoveredJob(jobId);
      } else {
        await blogAPI.rejectDiscoveredJob(jobId);
      }

      await fetchPendingReviewQueues();
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error(`Failed to ${actionLabel} discovered job:`, error);
      }

      alert(
        `Failed to ${actionLabel} job: ${
          error.response?.data?.error || error.message
        }`
      );
    } finally {
      setReviewAction(null);
    }
  };

  if (loading && page === 1) {
    return (
      <div className="min-h-screen bg-gray-50 p-8">
        <div className="flex items-center justify-center min-h-[400px]">
          <div className="text-gray-600 animate-pulse">Loading dashboard...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 p-8">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="flex justify-between items-center mb-8">
          <div>
            <h1 className="text-3xl font-bold text-gray-900">Dashboard</h1>
            <p className="text-gray-600 mt-1">Welcome to your admin dashboard</p>
          </div>
          <div className="flex space-x-4">
            <button
              onClick={() => fetchDashboardData(1)}
              className="bg-gray-200 text-gray-700 px-4 py-2 rounded-lg hover:bg-gray-300 flex items-center space-x-2"
              title="Refresh dashboard"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Refresh</span>
            </button>
            <Link to="/admin/jobs" className="flex items-center space-x-3 px-4 py-3 text-gray-700 hover:text-blue-600 hover:bg-blue-50 rounded-lg">
              <Briefcase className="w-5 h-5" />
              <span>Job Listings</span>
            </Link>
            <Link
              to="/admin/posts/new"
              className="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 flex items-center space-x-2"
            >
              <Plus className="w-5 h-5" />
              <span>New Post</span>
            </Link>
          </div>
        </div>

        {/* Error Display */}
        {error && (
          <div className="bg-red-50 border-l-4 border-red-400 p-4 mb-6">
            <div className="flex">
              <div className="flex-shrink-0">
                <XCircle className="h-5 w-5 text-red-400" />
              </div>
              <div className="ml-3">
                <p className="text-sm text-red-700">{error.message}</p>
                <button
                  onClick={() => fetchDashboardData(1)}
                  className="mt-2 text-sm font-medium text-red-700 hover:text-red-600"
                >
                  Try Again
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Stats Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
          <StatCard
            icon={<FileText className="w-6 h-6 text-blue-600" />}
            label="Total Posts"
            value={stats.totalPosts}
            bg="bg-blue-100"
          />
          <StatCard
            icon={<Folder className="w-6 h-6 text-green-600" />}
            label="Categories"
            value={stats.totalCategories}
            bg="bg-green-100"
          />
          <StatCard
            icon={<MessageSquare className="w-6 h-6 text-purple-600" />}
            label="Total Comments"
            value={stats.totalComments}
            bg="bg-purple-100"
          />
          <StatCard
            icon={<Users className="w-6 h-6 text-yellow-600" />}
            label="Pending Comments"
            value={stats.pendingComments}
            bg="bg-yellow-100"
          />
        </div>

                {/* AI Article and Discovered Job Review Queues */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 mb-8">

          {/* AI Article Review Queue */}
          <div className="bg-white rounded-lg shadow">
            <div className="px-6 py-4 border-b border-gray-200 flex justify-between items-center">
              <div>
                <h2 className="text-lg font-medium text-gray-900">
                  AI Article Review
                </h2>
                <p className="text-sm text-gray-500 mt-1">
                  {pendingArticleCount} awaiting approval
                </p>
              </div>

              <div className="flex items-center space-x-3">
                <button
                  onClick={fetchPendingReviewQueues}
                  disabled={reviewQueuesLoading}
                  className="text-gray-600 hover:text-gray-900 disabled:opacity-50"
                  title="Refresh review queues"
                >
                  <RefreshCw className={`w-4 h-4 ${reviewQueuesLoading ? 'animate-spin' : ''}`} />
                </button>

                <Link
                  to="/admin/posts"
                  className="text-blue-600 hover:text-blue-900 text-sm font-medium"
                >
                  All Posts
                </Link>
              </div>
            </div>

            <div className="divide-y divide-gray-200 max-h-[450px] overflow-y-auto">
              {reviewQueuesLoading && pendingArticles.length === 0 ? (
                <div className="px-6 py-8 text-center text-gray-500">
                  Loading AI articles...
                </div>
              ) : pendingArticles.length === 0 ? (
                <div className="px-6 py-8 text-center text-gray-500">
                  <CheckCircle className="w-8 h-8 mx-auto mb-2 text-green-500" />
                  No AI articles awaiting review
                </div>
              ) : (
                pendingArticles.map(article => {
                  const busy = reviewAction === `article-${article.id}`;

                  return (
                    <div key={article.id} className="px-6 py-4">
                      <div className="flex justify-between items-start gap-3">
                        <div className="min-w-0 flex-1">
                          <h3 className="text-sm font-semibold text-gray-900">
                            {article.title}
                          </h3>

                          <p className="text-xs text-gray-500 mt-1">
                            {article.category_name || article.category || 'Uncategorized'}
                            {' · '}
                            {article.created_at
                              ? new Date(article.created_at).toLocaleDateString()
                              : 'Date unavailable'}
                          </p>

                          <span className="inline-flex mt-2 px-2 py-1 text-xs rounded-full bg-yellow-100 text-yellow-800">
                            Pending Review
                          </span>
                        </div>

                        <div className="flex flex-col gap-2 flex-shrink-0">
                          <Link
                            to={`/admin/posts/edit/${article.id}`}
                            className="text-center text-blue-600 hover:text-blue-800 text-xs font-medium"
                          >
                            Edit
                          </Link>

                          <button
                            onClick={() => handleReviewArticle(article.id, 'approve')}
                            disabled={busy}
                            className="text-green-700 hover:text-green-900 text-xs font-medium disabled:opacity-50"
                          >
                            {busy ? 'Processing...' : 'Approve'}
                          </button>

                          <button
                            onClick={() => handleReviewArticle(article.id, 'reject')}
                            disabled={busy}
                            className="text-red-600 hover:text-red-800 text-xs font-medium disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {pendingArticleCount > pendingArticles.length && (
              <div className="px-6 py-3 border-t border-gray-200 text-sm text-gray-500">
                Showing {pendingArticles.length} of {pendingArticleCount} pending articles.
                Review the remaining articles through the review queue.
              </div>
            )}
          </div>

          {/* Discovered Job Review Queue */}
          <div className="bg-white rounded-lg shadow">
            <div className="px-6 py-4 border-b border-gray-200 flex justify-between items-center">
              <div>
                <h2 className="text-lg font-medium text-gray-900">
                  Discovered Job Review
                </h2>
                <p className="text-sm text-gray-500 mt-1">
                  {pendingJobCount} awaiting approval
                </p>
              </div>

              <Link
                to="/admin/jobs"
                className="text-blue-600 hover:text-blue-900 text-sm font-medium"
              >
                Manage Jobs
              </Link>
            </div>

            <div className="divide-y divide-gray-200 max-h-[450px] overflow-y-auto">
              {reviewQueuesLoading && pendingJobs.length === 0 ? (
                <div className="px-6 py-8 text-center text-gray-500">
                  Loading discovered jobs...
                </div>
              ) : pendingJobs.length === 0 ? (
                <div className="px-6 py-8 text-center text-gray-500">
                  <CheckCircle className="w-8 h-8 mx-auto mb-2 text-green-500" />
                  No discovered jobs awaiting review
                </div>
              ) : (
                pendingJobs.map(job => {
                  const busy = reviewAction === `job-${job.id}`;

                  return (
                    <div key={job.id} className="px-6 py-4">
                      <div className="flex justify-between items-start gap-3">
                        <div className="min-w-0 flex-1">
                          <h3 className="text-sm font-semibold text-gray-900">
                            {job.title}
                          </h3>

                          <p className="text-sm text-gray-700 mt-1">
                            {job.company_name || 'Company not specified'}
                          </p>

                          <p className="text-xs text-gray-500 mt-1">
                            {job.location || 'Location not specified'}
                            {job.job_type ? ` · ${job.job_type}` : ''}
                          </p>

                          <p className="text-xs text-gray-500 mt-1">
                            Source: {job.source_name || 'Unknown'}
                          </p>

                          <span className="inline-flex mt-2 px-2 py-1 text-xs rounded-full bg-yellow-100 text-yellow-800">
                            Pending Review
                          </span>
                        </div>

                        <div className="flex flex-col gap-2 flex-shrink-0">
                          <Link
                            to="/admin/jobs"
                            className="text-center text-blue-600 hover:text-blue-800 text-xs font-medium"
                          >
                            Edit / Manage
                          </Link>

                          <button
                            onClick={() => handleReviewJob(job.id, 'approve')}
                            disabled={busy}
                            className="text-green-700 hover:text-green-900 text-xs font-medium disabled:opacity-50"
                          >
                            {busy ? 'Processing...' : 'Approve'}
                          </button>

                          <button
                            onClick={() => handleReviewJob(job.id, 'reject')}
                            disabled={busy}
                            className="text-red-600 hover:text-red-800 text-xs font-medium disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {pendingJobCount > pendingJobs.length && (
              <div className="px-6 py-3 border-t border-gray-200 text-sm text-gray-500">
                Showing {pendingJobs.length} of {pendingJobCount} pending jobs.
                Manage the remaining jobs in Job Listings.
              </div>
            )}
          </div>
        </div>

        {reviewError && (
          <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 mb-6 text-sm text-yellow-800 flex justify-between items-center">
            <span>{reviewError}</span>
            <button
              onClick={fetchPendingReviewQueues}
              className="font-medium underline"
            >
              Retry
            </button>
          </div>
        )}

        {/* Two Column Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          {/* Recent Posts */}
          <div className="bg-white rounded-lg shadow">
            <div className="px-6 py-4 border-b border-gray-200 flex justify-between items-center">
              <h2 className="text-lg font-medium text-gray-900">Recent Posts</h2>
              <Link
                to="/admin/posts"
                className="text-blue-600 hover:text-blue-900 text-sm font-medium"
              >
                View All
              </Link>
            </div>
            <div className="divide-y divide-gray-200 max-h-[400px] overflow-y-auto">
              {recentPosts.length === 0 ? (
                <div className="px-6 py-8 text-center text-gray-500">
                  No posts found
                </div>
              ) : (
                recentPosts.map((post) => (
                  <div key={post.id} className="px-6 py-4 flex items-center justify-between">
                    <div className="flex-1 min-w-0">
                      <h3 className="text-sm font-medium text-gray-900 truncate" title={post.title}>
                        {post.title}
                      </h3>
                      <p className="text-sm text-gray-500 mt-1">
                        {post.category_name || 'Uncategorized'} • {new Date(post.created_at).toLocaleDateString()}
                      </p>
                    </div>
                    <div className="flex items-center space-x-4 flex-shrink-0">
                      <span className={`px-2 py-1 text-xs rounded-full ${
                        post.status === 'published'
                          ? 'bg-green-100 text-green-800'
                          : post.status === 'pending_review'
                          ? 'bg-yellow-100 text-yellow-800'
                          : post.status === 'rejected' || post.status === 'failed'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-gray-100 text-gray-800'
                      }`}>
                        {post.status === 'pending_review' ? 'Pending Review' : (post.status || 'draft')}
                        {post.generation_source === 'ai' && (
                          <span className="ml-1 text-purple-700" title="AI-generated">✦</span>
                        )}
                      </span>
                      <Link
                        to={`/admin/posts/edit/${post.id}`}
                        className="text-blue-600 hover:text-blue-900 text-sm font-medium"
                        title="Edit post"
                      >
                        Edit
                      </Link>
                      <a
                        href={`/post/${post.slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-gray-600 hover:text-gray-900"
                        title="View post"
                      >
                        <Eye className="w-4 h-4" />
                      </a>
                      <button
                        onClick={() => handleDeletePost(post.id)}
                        disabled={deletingId === post.id}
                        className="text-red-600 hover:text-red-800 disabled:opacity-50"
                        title="Delete post"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Load More Button */}
            {hasMore && recentPosts.length > 0 && (
              <div className="px-6 py-4 border-t border-gray-200 text-center">
                <button
                  onClick={loadMorePosts}
                  className="bg-gray-100 px-4 py-2 rounded-lg hover:bg-gray-200 disabled:opacity-50 text-sm"
                  disabled={loading}
                >
                  {loading ? 'Loading...' : 'Load More Posts'}
                </button>
              </div>
            )}
          </div>

          {/* Recent Comments */}
          <div className="bg-white rounded-lg shadow">
            <div className="px-6 py-4 border-b border-gray-200 flex justify-between items-center">
              <h2 className="text-lg font-medium text-gray-900">Recent Comments</h2>
              <div className="flex items-center space-x-2">
                <button
                  onClick={handleRefreshComments}
                  disabled={commentsLoading}
                  className="text-gray-600 hover:text-gray-900"
                  title="Refresh comments"
                >
                  <RefreshCw className={`w-4 h-4 ${commentsLoading ? 'animate-spin' : ''}`} />
                </button>
                <Link
                  to="/admin/comments"
                  className="text-blue-600 hover:text-blue-900 text-sm font-medium"
                >
                  View All
                </Link>
              </div>
            </div>
            <div className="divide-y divide-gray-200 max-h-[400px] overflow-y-auto">
              {commentsLoading ? (
                <div className="px-6 py-8 text-center">
                  <div className="text-gray-600 animate-pulse">Loading comments...</div>
                </div>
              ) : recentComments.length === 0 ? (
                <div className="px-6 py-8 text-center text-gray-500">
                  No comments yet
                </div>
              ) : (
                recentComments.map((comment) => (
                  <div key={comment.id} className="px-6 py-4">
                    <div className="flex justify-between items-start mb-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900 truncate">
                          {comment.author_name}
                        </p>
                        <p className="text-xs text-gray-500 truncate">
                          {comment.author_email}
                        </p>
                      </div>
                      <span className={`px-2 py-1 text-xs rounded-full flex-shrink-0 ${
                        comment.approved || comment.status === 'approved'
                          ? 'bg-green-100 text-green-600'
                          : 'bg-yellow-100 text-yellow-600'
                      }`}>
                        {comment.approved || comment.status === 'approved' ? 'Approved' : 'Pending'}
                      </span>
                    </div>
                    <p className="text-sm text-gray-700 mb-3 line-clamp-2">
                      {comment.content}
                    </p>
                    <div className="flex justify-between items-center">
                      <p className="text-xs text-gray-500">
                        On: <span className="font-medium">{comment.post_title || `Post #${comment.post_id}`}</span>
                      </p>
                      {!(comment.approved || comment.status === 'approved') && (
                        <div className="flex space-x-2">
                          <button
                            onClick={() => handleApproveComment(comment.id)}
                            disabled={moderatingCommentId === comment.id}
                            className="text-green-600 hover:text-green-800 disabled:opacity-80 flex items-center space-x-1 text-xs"
                            title="Approve comment"
                          >
                            <CheckCircle className="w-3 h-3" />
                            <span>Approve</span>
                          </button>
                          <button
                            onClick={() => handleRejectComment(comment.id)}
                            disabled={moderatingCommentId === comment.id}
                            className="text-red-600 hover:text-red-800 disabled:opacity-80 flex items-center space-x-1 text-xs"
                            title="Reject comment"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>Reject</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

// REUSABLE STAT CARD
const StatCard = ({ icon, label, value, bg }) => {
  // Ensure value is a valid number
  const displayValue = isNaN(value) || value === undefined || value === null ? 0 : value;

  return (
    <div className="bg-white rounded-lg shadow p-6">
      <div className="flex items-center">
        <div className={`p-3 rounded-lg ${bg}`}>{icon}</div>
        <div className="ml-4">
          <p className="text-sm text-gray-600">{label}</p>
          <p className="text-2xl font-semibold text-gray-900">
            {typeof displayValue === 'number' ? displayValue.toLocaleString() : displayValue}
          </p>
        </div>
      </div>
    </div>
  );
};

export default AdminDashboard;